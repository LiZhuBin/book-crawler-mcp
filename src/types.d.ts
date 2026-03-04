declare module 'pdf-parse' {
  interface PDFMetadata {
    info?: {
      Title?: string;
      Author?: string;
      Subject?: string;
      Keywords?: string;
      Producer?: string;
      Creator?: string;
      CreationDate?: string;
      ModDate?: string;
      [key: string]: string | undefined;
    };
    [key: string]: any;
  }

  interface PDFData {
    text: string;
    version: string;
    info: PDFMetadata;
    numpages: number;
    numrenderedpages: number;
    metadata?: PDFMetadata;
    totalPages?: number;
  }

  function pdf(data: Buffer | string, options?: any): Promise<PDFData>;
  export = pdf;
}
