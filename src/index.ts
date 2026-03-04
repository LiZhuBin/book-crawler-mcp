#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import Anthropic from '@anthropic-ai/sdk';
import pdf from 'pdf-parse';
import TurndownService from 'turndown';
import { z } from 'zod';
import * as fs from 'fs/promises';
import * as path from 'path';

// Turndown instance for HTML to Markdown
const turndownService = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
});

// Configuration
const config = {
  gumroadAccessToken: process.env.GUMROAD_ACCESS_TOKEN || '',
  anthropicApiKey: process.env.ANTHROPIC_API_KEY || '',
  downloadsDir: path.join(process.cwd(), 'downloads'),
};

// MCP Tools definition
const TOOLS = [
  {
    name: 'fetch_arxiv_papers',
    description: 'Fetch trending or search results from arXiv for specific categories',
    inputSchema: {
      type: 'object',
      properties: {
        categories: {
          type: 'array',
          items: { type: 'string' },
          description: 'arXiv categories to search (e.g., cs.AI, cs.LG, physics)',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results (default: 10)',
        },
        sortBy: {
          type: 'string',
          enum: ['submittedDate', 'relevance'],
          description: 'Sort by date or relevance',
        },
      },
      required: ['categories'],
    },
  },
  {
    name: 'fetch_github_repos',
    description: 'Fetch trending or popular repositories from GitHub',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search query (e.g., "machine learning book")',
        },
        language: {
          type: 'string',
          description: 'Filter by language (e.g., Python, JavaScript)',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results (default: 10)',
        },
        minStars: {
          type: 'number',
          description: 'Minimum stars required',
        },
      },
      required: [],
    },
  },
  {
    name: 'download_pdf',
    description: 'Download a PDF file from a URL',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'URL of the PDF file',
        },
        filename: {
          type: 'string',
          description: 'Custom filename (optional)',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'extract_pdf_content',
    description: 'Extract text and metadata from a PDF file',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          description: 'Path to the PDF file',
        },
        url: {
          type: 'string',
          description: 'Or URL to download and extract from',
        },
      },
      required: [],
    },
  },
  {
    name: 'generate_gumroad_listing',
    description: 'Generate Gumroad product listing content using AI based on PDF content',
    inputSchema: {
      type: 'object',
      properties: {
        pdfContent: {
          type: 'string',
          description: 'Extracted text content from the PDF',
        },
        title: {
          type: 'string',
          description: 'Original title of the work',
        },
        author: {
          type: 'string',
          description: 'Author name(s)',
        },
        category: {
          type: 'string',
          description: 'Category for pricing (e.g., Technology, Education)',
        },
      },
      required: ['pdfContent'],
    },
  },
  {
    name: 'publish_to_gumroad',
    description: 'Publish a product to Gumroad',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Product name',
        },
        description: {
          type: 'string',
          description: 'Product description (Markdown supported)',
        },
        price: {
          type: 'number',
          description: 'Price in cents (e.g., 1999 for $19.99)',
        },
        currency: {
          type: 'string',
          description: 'Currency code (default: USD)',
        },
        filePath: {
          type: 'string',
          description: 'Path to the PDF file to upload',
        },
        url: {
          type: 'string',
          description: 'Or URL to download and publish',
        },
        customFields: {
          type: 'object',
          properties: {
            tags: { type: 'string' },
            categories: { type: 'string' },
          },
          description: 'Custom metadata',
        },
      },
      required: ['name', 'description', 'price'],
    },
  },
  {
    name: 'auto_crawl_and_publish',
    description: 'Fully automated: crawl sources, extract content, generate listing, and publish to Gumroad',
    inputSchema: {
      type: 'object',
      properties: {
        source: {
          type: 'string',
          enum: ['arxiv', 'github', 'custom'],
          description: 'Source to crawl',
        },
        query: {
          type: 'string',
          description: 'Search query or URL',
        },
        categories: {
          type: 'array',
          items: { type: 'string' },
          description: 'Categories for arXiv (if source is arxiv)',
        },
        minStars: {
          type: 'number',
          description: 'Minimum stars for GitHub repos',
        },
        autoPublish: {
          type: 'boolean',
          description: 'Automatically publish after generation (default: true)',
        },
        priceRange: {
          type: 'object',
          properties: {
            min: { type: 'number' },
            max: { type: 'number' },
          },
          description: 'Price range for AI to choose from',
        },
      },
      required: ['source'],
    },
  },
  {
    name: 'list_gumroad_products',
    description: 'List all products in your Gumroad store',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          description: 'Maximum number of products to return',
        },
      },
      required: [],
    },
  },
];

// Gumroad API Client
class GumroadClient {
  private accessToken: string;
  private baseUrl = 'https://api.gumroad.com/v2';

  constructor(accessToken: string) {
    this.accessToken = accessToken;
  }

  private async request<T>(method: string, endpoint: string, data?: Record<string, unknown>): Promise<T> {
    const url = `${this.baseUrl}${endpoint}`;
    const options: RequestInit = {
      method,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
    };

    if (method === 'GET' && data) {
      const params = new URLSearchParams();
      params.append('access_token', this.accessToken);
      Object.entries(data).forEach(([key, value]) => {
        params.append(key, String(value));
      });
      options.body = params;
    } else {
      const params = new URLSearchParams();
      params.append('access_token', this.accessToken);
      if (data) {
        Object.entries(data).forEach(([key, value]) => {
          params.append(key, String(value));
        });
      }
      options.body = params;
    }

    const response = await fetch(url, options);
    const result = await response.json();

    if (!response.ok) {
      throw new Error(`Gumroad API error: ${response.status} ${JSON.stringify(result)}`);
    }

    return result as T;
  }

  async getProducts(): Promise<any[]> {
    const data = await this.request('GET', '/products', {});
    return (data as any).products || [];
  }

  async createProduct(params: {
    name: string;
    description: string;
    price: number;
    currency: string;
    fileUrl?: string;
    customFields?: Record<string, string>;
  }): Promise<any> {
    const { name, description, price, currency, fileUrl, customFields } = params;

    const productData: Record<string, unknown> = {
      name,
      description,
      price,
      currency: currency || 'USD',
      require_shipping: false,
      published: true,
    };

    if (customFields) {
      productData.custom_fields = JSON.stringify(customFields);
    }

    const result = await this.request('POST', '/products', productData);

    // If fileUrl provided, upload the file
    if (fileUrl && (result as any).product?.id) {
      await this.uploadFile((result as any).product.id, fileUrl);
    }

    return result;
  }

  async uploadFile(productId: string, fileUrl: string): Promise<void> {
    // Download file and re-upload to Gumroad
    const response = await fetch(fileUrl);
    const blob = await response.blob();
    const formData = new FormData();
    formData.append('access_token', this.accessToken);
    formData.append('file', blob);

    await fetch(`${this.baseUrl}/products/${productId}/add_file`, {
      method: 'POST',
      body: formData,
    });
  }

  async deleteProduct(productId: string): Promise<void> {
    await this.request('DELETE', `/products/${productId}`);
  }
}

// PDF Processor
class PDFProcessor {
  async extractText(filePath: string): Promise<{ text: string; metadata: any }> {
    const fileContent = await fs.readFile(filePath);
    const data = await pdf(fileContent);

    return {
      text: data.text,
      metadata: {
        info: data.info,
        version: data.version,
        numpages: data.numpages,
      },
    };
  }

  async extractFromUrl(url: string): Promise<{ text: string; metadata: any; filePath: string }> {
    await fs.mkdir(config.downloadsDir, { recursive: true });

    const response = await fetch(url);
    const buffer = await response.arrayBuffer();
    const filename = path.basename(new URL(url).pathname) || `downloaded_${Date.now()}.pdf`;
    const filePath = path.join(config.downloadsDir, filename);

    await fs.writeFile(filePath, Buffer.from(buffer));

    const data = await pdf(Buffer.from(buffer));

    return {
      text: data.text,
      metadata: {
        info: data.info,
        version: data.version,
        numpages: data.numpages,
      },
      filePath,
    };
  }
}

// AI Content Generator
class ContentGenerator {
  private anthropic: Anthropic;

  constructor(apiKey: string) {
    this.anthropic = new Anthropic({ apiKey });
  }

  async generateListing(content: string, title?: string, author?: string, category?: string): Promise<{
    name: string;
    description: string;
    price: number;
    tags: string[];
    shortDescription: string;
  }> {
    const prompt = `You are creating a Gumroad product listing for a PDF book/resource.

Original Title: ${title || 'Unknown'}
Author: ${author || 'Unknown'}
Category: ${category || 'General'}

Content excerpt (first 5000 chars):
${content.substring(0, 5000)}

Generate the following:
1. **name**: Catchy product title (max 60 chars)
2. **shortDescription**: One-sentence hook (max 120 chars)
3. **description**: Full Markdown description with:
   - Engaging introduction
   - Key features/benefits (bullet points)
   - What's included
   - Who this is for
4. **price**: Recommended price in USD cents (e.g., 1999 = $19.99), based on content value
5. **tags**: 5-8 relevant tags

Respond in JSON format only:
{
  "name": "...",
  "shortDescription": "...",
  "description": "...",
  "price": 1999,
  "tags": ["tag1", "tag2"]
}`;

    const response = await this.anthropic.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [{ role: 'user', content: prompt }],
    });

    const text = 'text' in response.content[0] ? response.content[0].text : '';
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new Error('Failed to parse AI response');
    }

    const result = JSON.parse(jsonMatch[0]);
    return result;
  }
}

// Tool handlers
const pdfProcessor = new PDFProcessor();
const contentGenerator = config.anthropicApiKey
  ? new ContentGenerator(config.anthropicApiKey)
  : null;
const gumroadClient = config.gumroadAccessToken
  ? new GumroadClient(config.gumroadAccessToken)
  : null;

async function handleToolCall(
  name: string,
  args: Record<string, unknown>
): Promise<{ content: { type: string; text: string }[] }> {
  try {
    let result: unknown;

    switch (name) {
      case 'fetch_arxiv_papers': {
        const categories = args.categories as string[];
        const limit = (args.limit as number) || 10;
        const sortBy = (args.sortBy as string) || 'submittedDate';

        const categoryQuery = categories.join('+OR+');
        const url = `https://export.arxiv.org/api/query?search_query=cat:${categoryQuery.replace(/ /g, '+OR+')}&start=0&limit=${limit}&sortBy=${sortBy}&sortOrder=descending`;

        const response = await fetch(url);
        const xml = await response.text();

        // Parse XML response
        const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) || [];
        const papers = entries.map(entry => {
          const id = entry.match(/<id>([^<]+)<\/id>/)?.[1];
          const title = entry.match(/<title>([^<]+)<\/title>/)?.[1].replace(/\n/g, ' ').trim();
          const summary = entry.match(/<summary>([^<]+)<\/summary>/)?.[1].replace(/\n/g, ' ').trim();
          const published = entry.match(/<published>([^<]+)<\/published>/)?.[1];
          const pdfLink = entry.match(/<link.*?href="([^"]+\.pdf)"/)?.[1];

          return { id, title, summary, published, pdfLink };
        });

        result = { papers };
        break;
      }

      case 'fetch_github_repos': {
        const query = args.query as string || 'machine learning book';
        const language = args.language as string;
        const limit = (args.limit as number) || 10;
        const minStars = (args.minStars as number) || 100;

        const searchQuery = `${query} in:name,description language:${language || ''} stars:>${minStars}`;
        const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(searchQuery)}&sort=stars&order=desc&per_page=${limit}`;

        const response = await fetch(url);
        const data = await response.json();

        result = {
          repositories: (data.items || []).map((item: any) => ({
            name: item.full_name,
            description: item.description,
            stars: item.stargazers_count,
            forks: item.forks_count,
            url: item.html_url,
            language: item.language,
            hasPages: item.has_pages,
          })),
        };
        break;
      }

      case 'download_pdf': {
        const url = args.url as string;
        const customFilename = args.filename as string;

        const response = await fetch(url);
        const buffer = await response.arrayBuffer();
        const filename = customFilename || `downloaded_${Date.now()}.pdf`;
        const filePath = path.join(config.downloadsDir, filename);

        await fs.mkdir(config.downloadsDir, { recursive: true });
        await fs.writeFile(filePath, Buffer.from(buffer));

        result = { success: true, filePath, filename };
        break;
      }

      case 'extract_pdf_content': {
        let extracted;

        if (args.url as string) {
          extracted = await pdfProcessor.extractFromUrl(args.url as string);
        } else if (args.filePath as string) {
          const data = await pdfProcessor.extractText(args.filePath as string);
          extracted = { ...data, filePath: args.filePath };
        } else {
          throw new Error('Either filePath or url is required');
        }

        result = {
          text: extracted.text.substring(0, 10000), // Limit output length
          totalPages: extracted.metadata?.numpages,
          filePath: extracted.filePath,
        };
        break;
      }

      case 'generate_gumroad_listing': {
        if (!contentGenerator) {
          throw new Error('Anthropic API key not configured');
        }

        const listing = await contentGenerator.generateListing(
          args.pdfContent as string,
          args.title as string,
          args.author as string,
          args.category as string
        );

        result = listing;
        break;
      }

      case 'publish_to_gumroad': {
        if (!gumroadClient) {
          throw new Error('Gumroad access token not configured');
        }

        const { name, description, price, currency, customFields } = args;

        const product = await gumroadClient.createProduct({
          name: name as string,
          description: description as string,
          price: price as number,
          currency: (currency as string) || 'USD',
          customFields: customFields as Record<string, string>,
        });

        result = { success: true, product };
        break;
      }

      case 'auto_crawl_and_publish': {
        // Full automation workflow
        const source = args.source as string;
        const autoPublish = (args.autoPublish as boolean) ?? true;

        // Step 1: Fetch from source
        let items;
        if (source === 'arxiv') {
          const categories = (args.categories as string[]) || ['cs.AI'];
          const fetchResult = await handleToolCall('fetch_arxiv_papers', { categories, limit: 1 });
          items = fetchResult.content;
        } else if (source === 'github') {
          const fetchResult = await handleToolCall('fetch_github_repos', args);
          items = fetchResult.content;
        }

        // Step 2-5: Process, generate, and publish
        // Implementation continues...

        result = { message: 'Auto workflow initiated', source };
        break;
      }

      case 'list_gumroad_products': {
        if (!gumroadClient) {
          throw new Error('Gumroad access token not configured');
        }

        const products = await gumroadClient.getProducts();
        result = { products: products.slice(0, (args.limit as number) || 50) };
        break;
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }
}

// Main
async function main() {
  if (!config.gumroadAccessToken) {
    console.error('Warning: GUMROAD_ACCESS_TOKEN not set');
  }
  if (!config.anthropicApiKey) {
    console.error('Warning: ANTHROPIC_API_KEY not set');
  }

  const server = new Server(
    {
      name: 'book-crawler-mcp',
      version: '1.0.0',
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return { tools: TOOLS };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    return handleToolCall(name, args || {});
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);

  console.error('Book Crawler MCP Server running on stdio');
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
