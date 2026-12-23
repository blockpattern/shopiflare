import { addContent, addProductMedia, deleteContent, deleteProductMedia, reorderContent, reorderProductMedia, updateContent, updateProductMedia } from "../../services/products-media.ts";
import { archiveProduct, createProduct, deleteProduct, duplicateProduct, getProductEditor, listProducts, restoreProduct, updateProduct } from "../../services/products-catalog.ts";
import { getPageLayout, resetPageLayout, savePageLayout } from "../../services/page-layouts.ts";
import { createCollection, deleteCollection, getCollection, listCollections, reorderCollections, updateCollection } from "../../services/collections-admin.ts";
import { deleteMedia, listMedia, mediaUsage, updateMediaAlt, uploadMedia } from "../../services/media-admin.ts";
import {
  applyRateChange, getPriceMatrix, getPricingRule, listCurrencies, listPriceHistory, marginReport, previewRateChange, saveCurrency, savePriceMatrix, updatePricingRule,
} from "../../services/pricing-admin.ts";
import type { Actor } from "../../services/products-common.ts";
import { completeFileUpload, deleteProductFile, listProductFiles, startFileUpload, updateProductFile, uploadFilePart } from "../../services/product-files.ts";
import { createSource, createSupplier, deleteSource, deleteSupplier, listSources, listSuppliers, updateSource, updateSupplier, variantsWithoutSource } from "../../services/suppliers-admin.ts";
import { createVariant, deleteVariant, renameOptionNames, reorderVariants, updateVariant } from "../../services/variants-admin.ts";
import { listInventory, returnToStock, saveStock, stockHistory, updateStockSettings } from "../../services/stock.ts";
import { type AdminRequest, type AdminRoute, bigBody } from "../router.ts";

// Catalogue admin routes (products, variants, pricing matrix, collections, product media and content, page layouts, media library,
// currencies, margin report, suppliers). Handlers stay thin: build the actor from the Access identity (a client can never choose it),
// pass the request data to a service in packages/api/src/services, return the result. Documented in docs/api-admin-catalogue.md.

const actorOf = (r: AdminRequest): Actor => ({ email: r.user.email, isOwner: r.user.role === "owner" });
const q = (r: AdminRequest, name: string): string | undefined => r.url.searchParams.get(name) ?? undefined;
const flag = (r: AdminRequest, name: string): boolean => r.url.searchParams.get(name) === "1";
const P = "/api/admin";

export const catalogRoutes: AdminRoute[] = [
  // ---- products
  {
    method: "GET",
    path: `${P}/products`,
    handler: (r) => listProducts(r.env, { status: q(r, "status"), collection: q(r, "collection"), q: q(r, "q"), attention: flag(r, "attention"), dsers: q(r, "dsers"), currency: q(r, "currency"), limit: r.queryNumber("limit"), cursor: q(r, "cursor") }),
  },
  { method: "POST", path: `${P}/products`, handler: async (r) => createProduct(r.env, actorOf(r), await r.body()) },
  { method: "GET", path: `${P}/products/:id`, handler: (r) => getProductEditor(r.env, r.params["id"]!) },
  { method: "PATCH", path: `${P}/products/:id`, handler: async (r) => updateProduct(r.env, actorOf(r), r.params["id"]!, await r.body()) },
  { method: "POST", path: `${P}/products/:id/duplicate`, role: "owner", handler: (r) => duplicateProduct(r.env, actorOf(r), r.params["id"]!) },
  { method: "POST", path: `${P}/products/:id/archive`, role: "owner", handler: (r) => archiveProduct(r.env, actorOf(r), r.params["id"]!) },
  { method: "POST", path: `${P}/products/:id/restore`, role: "owner", handler: (r) => restoreProduct(r.env, actorOf(r), r.params["id"]!) },
  { method: "DELETE", path: `${P}/products/:id`, handler: (r) => deleteProduct(r.env, actorOf(r), r.params["id"]!) },

  // ---- variants, options, prices, sources
  { method: "GET", path: `${P}/products/:id/variants`, handler: (r) => getPriceMatrix(r.env, r.params["id"]!) },
  { method: "POST", path: `${P}/products/:id/variants`, role: "owner", handler: async (r) => createVariant(r.env, actorOf(r), r.params["id"]!, await r.body()) },
  { method: "POST", path: `${P}/products/:id/variants/reorder`, handler: async (r) => reorderVariants(r.env, actorOf(r), r.params["id"]!, await r.body()) },
  { method: "PUT", path: `${P}/products/:id/option-names`, handler: async (r) => renameOptionNames(r.env, actorOf(r), r.params["id"]!, await r.body()) },
  { method: "PUT", path: `${P}/products/:id/prices`, role: "owner", handler: async (r) => savePriceMatrix(r.env, actorOf(r), r.params["id"]!, await r.body()) },
  { method: "PATCH", path: `${P}/variants/:id`, handler: async (r) => updateVariant(r.env, actorOf(r), r.params["id"]!, await r.body()) },
  { method: "DELETE", path: `${P}/variants/:id`, handler: (r) => deleteVariant(r.env, actorOf(r), r.params["id"]!) },
  { method: "GET", path: `${P}/variants/:id/price-history`, handler: (r) => listPriceHistory(r.env, r.params["id"]!, { currency: q(r, "currency"), limit: r.queryNumber("limit"), cursor: q(r, "cursor") }) },
  { method: "GET", path: `${P}/variants/:id/sources`, handler: (r) => listSources(r.env, r.params["id"]!) },
  { method: "POST", path: `${P}/variants/:id/sources`, handler: async (r) => createSource(r.env, actorOf(r), r.params["id"]!, await r.body()) },
  { method: "PATCH", path: `${P}/sources/:id`, handler: async (r) => updateSource(r.env, actorOf(r), r.params["id"]!, await r.body()) },
  { method: "DELETE", path: `${P}/sources/:id`, handler: (r) => deleteSource(r.env, actorOf(r), r.params["id"]!) },

  // ---- stock counts
  { method: "GET", path: `${P}/inventory`, handler: (r) => listInventory(r.env, { q: q(r, "q"), show: q(r, "show"), limit: r.queryNumber("limit"), cursor: q(r, "cursor") }) },
  { method: "POST", path: `${P}/inventory`, handler: async (r) => saveStock(r.env, actorOf(r), await r.body()) },
  { method: "GET", path: `${P}/variants/:id/stock-history`, handler: (r) => stockHistory(r.env, r.params["id"]!, { limit: r.queryNumber("limit"), cursor: r.queryNumber("cursor") }) },
  { method: "POST", path: `${P}/orders/:id/restock`, handler: async (r) => returnToStock(r.env, actorOf(r), { ...(await r.body()), orderId: r.params["id"]! }) },
  { method: "PUT", path: `${P}/settings/stock`, role: "owner", handler: async (r) => updateStockSettings(r.env, actorOf(r), await r.body()) },

  // ---- collections
  { method: "GET", path: `${P}/collections`, handler: (r) => listCollections(r.env, { limit: r.queryNumber("limit"), cursor: q(r, "cursor") }) },
  { method: "POST", path: `${P}/collections`, handler: async (r) => createCollection(r.env, actorOf(r), await r.body()) },
  { method: "POST", path: `${P}/collections/reorder`, handler: async (r) => reorderCollections(r.env, actorOf(r), await r.body()) },
  { method: "GET", path: `${P}/collections/:id`, handler: (r) => getCollection(r.env, r.params["id"]!) },
  { method: "PATCH", path: `${P}/collections/:id`, handler: async (r) => updateCollection(r.env, actorOf(r), r.params["id"]!, await r.body()) },
  { method: "DELETE", path: `${P}/collections/:id`, handler: (r) => deleteCollection(r.env, actorOf(r), r.params["id"]!) },

  // ---- product media and content
  { method: "POST", path: `${P}/products/:id/media`, handler: async (r) => addProductMedia(r.env, actorOf(r), r.params["id"]!, await r.body()) },
  { method: "POST", path: `${P}/products/:id/media/reorder`, handler: async (r) => reorderProductMedia(r.env, actorOf(r), r.params["id"]!, await r.body()) },
  { method: "PATCH", path: `${P}/products/:id/media/:mediaId`, handler: async (r) => updateProductMedia(r.env, actorOf(r), r.params["id"]!, r.params["mediaId"]!, await r.body()) },
  { method: "DELETE", path: `${P}/products/:id/media/:mediaId`, handler: (r) => deleteProductMedia(r.env, actorOf(r), r.params["id"]!, r.params["mediaId"]!) },
  { method: "POST", path: `${P}/products/:id/content`, handler: async (r) => addContent(r.env, actorOf(r), r.params["id"]!, await r.body()) },
  { method: "POST", path: `${P}/products/:id/content/reorder`, handler: async (r) => reorderContent(r.env, actorOf(r), r.params["id"]!, await r.body()) },
  { method: "PATCH", path: `${P}/products/:id/content/:contentId`, handler: async (r) => updateContent(r.env, actorOf(r), r.params["id"]!, r.params["contentId"]!, await r.body()) },
  { method: "DELETE", path: `${P}/products/:id/content/:contentId`, handler: (r) => deleteContent(r.env, actorOf(r), r.params["id"]!, r.params["contentId"]!) },

  // ---- files of digital products. An upload is a start, one PUT per part (raw bytes) and a complete; DELETE stops it or removes the file.
  { method: "GET", path: `${P}/products/:id/files`, handler: (r) => listProductFiles(r.env, r.params["id"]!) },
  { method: "POST", path: `${P}/products/:id/files`, handler: async (r) => startFileUpload(r.env, actorOf(r), r.params["id"]!, await r.body()) },
  { method: "PUT", path: `${P}/product-files/:id/parts/:part`, handler: (r) => { r.requireXhr(); return uploadFilePart(r.env, r.params["id"]!, Number(r.params["part"]), r.request); } },
  { method: "POST", path: `${P}/product-files/:id/complete`, handler: async (r) => completeFileUpload(r.env, actorOf(r), r.params["id"]!, await bigBody(r)) },
  { method: "PATCH", path: `${P}/product-files/:id`, handler: async (r) => updateProductFile(r.env, actorOf(r), r.params["id"]!, await r.body()) },
  { method: "DELETE", path: `${P}/product-files/:id`, handler: (r) => deleteProductFile(r.env, actorOf(r), r.params["id"]!) },

  // ---- page layouts (product and category pages)
  { method: "GET", path: `${P}/products/:id/page-layout`, handler: (r) => getPageLayout(r.env, "product", r.params["id"]!) },
  { method: "PUT", path: `${P}/products/:id/page-layout`, handler: async (r) => savePageLayout(r.env, actorOf(r), "product", r.params["id"]!, (await r.body())["layout"]) },
  { method: "DELETE", path: `${P}/products/:id/page-layout`, handler: (r) => resetPageLayout(r.env, actorOf(r), "product", r.params["id"]!) },
  { method: "GET", path: `${P}/collections/:id/page-layout`, handler: (r) => getPageLayout(r.env, "collection", r.params["id"]!) },
  { method: "PUT", path: `${P}/collections/:id/page-layout`, handler: async (r) => savePageLayout(r.env, actorOf(r), "collection", r.params["id"]!, (await r.body())["layout"]) },
  { method: "DELETE", path: `${P}/collections/:id/page-layout`, handler: (r) => resetPageLayout(r.env, actorOf(r), "collection", r.params["id"]!) },
  { method: "GET", path: `${P}/pages/:id/page-layout`, handler: (r) => getPageLayout(r.env, "page", r.params["id"]!) },
  { method: "PUT", path: `${P}/pages/:id/page-layout`, handler: async (r) => savePageLayout(r.env, actorOf(r), "page", r.params["id"]!, (await r.body())["layout"]) },
  { method: "DELETE", path: `${P}/pages/:id/page-layout`, handler: (r) => resetPageLayout(r.env, actorOf(r), "page", r.params["id"]!) },

  // ---- media library
  {
    method: "POST",
    path: `${P}/media`,
    async handler(r) {
      r.requireXhr();
      return uploadMedia(r.env, actorOf(r), r.request, r.url);
    },
  },
  { method: "GET", path: `${P}/media`, handler: (r) => listMedia(r.env, { kind: q(r, "kind"), q: q(r, "q"), limit: r.queryNumber("limit"), cursor: q(r, "cursor") }) },
  { method: "GET", path: `${P}/media/:id/usage`, handler: (r) => mediaUsage(r.env, r.params["id"]!) },
  { method: "PATCH", path: `${P}/media/:id`, handler: async (r) => updateMediaAlt(r.env, actorOf(r), r.params["id"]!, await r.body()) },
  { method: "DELETE", path: `${P}/media/:id`, handler: (r) => deleteMedia(r.env, actorOf(r), r.params["id"]!) },

  // ---- currencies, pricing rule, previews
  { method: "GET", path: `${P}/currencies`, handler: (r) => listCurrencies(r.env) },
  { method: "PUT", path: `${P}/currencies/:code`, role: "owner", handler: async (r) => saveCurrency(r.env, actorOf(r), r.params["code"]!, await r.body()) },
  {
    method: "GET",
    path: `${P}/pricing/preview`,
    handler: (r) => previewRateChange(r.env, { currency: q(r, "currency"), rateMicro: r.queryNumber("rateMicro"), roundStepMinor: r.queryNumber("roundStepMinor"), roundEndingMinor: r.queryNumber("roundEndingMinor"), limit: r.queryNumber("limit"), cursor: q(r, "cursor") }),
  },
  { method: "POST", path: `${P}/pricing/apply-rate-change`, role: "owner", handler: async (r) => applyRateChange(r.env, actorOf(r), await r.body()) },
  { method: "GET", path: `${P}/pricing/rule`, handler: (r) => getPricingRule(r.env) },
  { method: "PUT", path: `${P}/pricing/rule`, role: "owner", handler: async (r) => updatePricingRule(r.env, actorOf(r), await r.body()) },

  // ---- reports and suppliers
  {
    method: "GET",
    path: `${P}/reports/margin`,
    handler: (r) => marginReport(r.env, { currency: q(r, "currency"), sort: q(r, "sort"), dir: q(r, "dir"), belowFloor: flag(r, "belowFloor"), floorBp: r.queryNumber("floorBp"), limit: r.queryNumber("limit"), cursor: q(r, "cursor") }),
  },
  { method: "GET", path: `${P}/reports/variants-without-source`, handler: (r) => variantsWithoutSource(r.env, { limit: r.queryNumber("limit"), cursor: q(r, "cursor"), status: q(r, "status") }) },
  { method: "GET", path: `${P}/suppliers`, handler: (r) => listSuppliers(r.env, { limit: r.queryNumber("limit"), cursor: q(r, "cursor") }) },
  { method: "POST", path: `${P}/suppliers`, handler: async (r) => createSupplier(r.env, actorOf(r), await r.body()) },
  { method: "PATCH", path: `${P}/suppliers/:id`, handler: async (r) => updateSupplier(r.env, actorOf(r), r.params["id"]!, await r.body()) },
  { method: "DELETE", path: `${P}/suppliers/:id`, handler: (r) => deleteSupplier(r.env, actorOf(r), r.params["id"]!) },
];
