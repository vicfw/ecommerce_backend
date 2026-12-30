export type SourceContext = {
  sourceKey: string;
  baseUrl: string;
  markupToman: number;
  currencyUnit: "toman" | "rial";
  config: Record<string, unknown>;
};

export type NormalizedCategory = {
  externalId: string;
  parentExternalId: string | null;
  name: string;
  slug: string;
  description: string | null;
  image: string | null;
};

export type NormalizedBrand = {
  externalId: string;
  name: string;
  engName: string;
  slug: string;
  logoUrl: string | null;
};

export type NormalizedVariant = {
  externalId: string;
  title: string;
  sku: string | null;
  barcode: string | null;
  options: Record<string, string>;
  sourceRegularPrice: number;
  sourceSalePrice: number;
  stock: number;
  isUnlimitedStock: boolean;
  isInStock: boolean;
  weight: number;
  images: string[];
  isDefault: boolean;
};

export type NormalizedProduct = {
  externalId: string;
  prName: string;
  enName: string;
  slug: string;
  description: string;
  sourceUrl: string;
  weight: number;
  images: string[];
  categoryExternalIds: string[];
  brandExternalId: string | null;
  isInStock: boolean;
  isBackorder: boolean;
  variants: NormalizedVariant[];
  rawPayload: unknown;
};

export type NormalizedPriceStock = {
  externalId: string;
  variantExternalId: string;
  sourceRegularPrice: number;
  sourceSalePrice: number;
  stock: number;
  isUnlimitedStock: boolean;
  isInStock: boolean;
  isBackorder: boolean;
  rawPayload: unknown;
};

export type PageResult<T> = {
  items: T[];
  quarantined: Array<{
    externalId: string;
    reason: string;
    details: string;
    rawPayload: unknown;
  }>;
  page: number;
  totalPages: number;
  totalItems: number;
  schemaFingerprint: string | null;
};

export interface SourceProvider {
  readonly key: string;
  fetchCategories(ctx: SourceContext): Promise<NormalizedCategory[]>;
  fetchBrands(ctx: SourceContext): Promise<NormalizedBrand[]>;
  fetchProductPage(
    ctx: SourceContext,
    page: number,
  ): Promise<PageResult<NormalizedProduct>>;
  fetchPriceStockPage(
    ctx: SourceContext,
    page: number,
  ): Promise<PageResult<NormalizedPriceStock>>;
}
