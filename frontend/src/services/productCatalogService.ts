import { api } from "./httpClient";

export interface CatalogPrice {
  nickname: string | null;
  unitAmount: number;
  currency: string;
  interval: string | null;
  intervalCount: number;
  type: string;
  lookupKey: string | null;
  version: number;
}
export interface CatalogEntitlement { entitlementKey: string; value: string }
export interface CatalogProduct {
  slug: string;
  name: string;
  description: string | null;
  orgPlan: string;
  displayOrder: number;
  trialDays: number;
  prices: CatalogPrice[];
  entitlements: CatalogEntitlement[];
}
export const productCatalogService = {
  list: () => api.get<CatalogProduct[]>("/catalog/products"),
};
