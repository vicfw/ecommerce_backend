import * as cheerio from "cheerio";

export const decodeHtmlEntities = (input: string): string => {
  if (!input) return "";
  const $ = cheerio.load(`<span>${input}</span>`);
  return $("span").text().trim();
};

export const buildAsciiSlug = (
  rawSlug: string | null | undefined,
  fallbackPrefix: string,
  externalId: string,
  appendId = false,
): string => {
  let decoded = (rawSlug ?? "").trim();
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // Keep raw string if malformed percent-encoding
  }

  const ascii = decoded
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 160);

  const isPureAscii = /^[\x00-\x7F]*$/.test(decoded);
  if (!ascii || ascii.length < 2 || (!isPureAscii && ascii.length < 4)) {
    return `${fallbackPrefix}-${externalId}`;
  }

  return appendId ? `${ascii}-${externalId}` : ascii;
};

export const encodeImageUrl = (rawUrl: string): string => {
  const trimmed = rawUrl.trim();
  try {
    const u = new URL(trimmed);
    u.pathname = u.pathname
      .split("/")
      .map((seg) => encodeURIComponent(decodeURIComponent(seg)))
      .join("/");
    return u.toString();
  } catch {
    return encodeURI(trimmed);
  }
};

export const sanitizeProductHtml = (
  rawHtml: string | null | undefined,
  stripMentions: string[] = [],
  supplierHosts: string[] = [],
): string => {
  if (!rawHtml?.trim()) return "";

  const $ = cheerio.load(`<div id="root">${rawHtml}</div>`);
  const root = $("#root");

  root.find("script, style, iframe, object, embed, form, input, button").remove();

  root.find("a").each((_, el) => {
    const href = ($(el).attr("href") ?? "").toLowerCase();
    const isSupplierLink = supplierHosts.some((host) =>
      href.includes(host.toLowerCase()),
    );
    if (isSupplierLink || !href || href.startsWith("javascript:")) {
      $(el).replaceWith($(el).text());
    } else {
      $(el).attr("rel", "nofollow noopener noreferrer");
    }
  });

  root.find("*").each((_, el) => {
    const attribs = (el as { attribs?: Record<string, string> }).attribs ?? {};
    for (const attr of Object.keys(attribs)) {
      if (
        attr === "style" ||
        attr === "class" ||
        attr === "id" ||
        attr.startsWith("on") ||
        attr.startsWith("data-")
      ) {
        $(el).removeAttr(attr);
      }
    }
  });

  let html = root.html() ?? "";

  for (const mention of stripMentions) {
    if (!mention.trim()) continue;
    const escaped = mention.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    html = html.replace(new RegExp(escaped, "gi"), "");
  }

  return html.replace(/\s{2,}/g, " ").trim();
};

export type PricingResult =
  | {
      valid: true;
      sourceRegularPrice: number;
      sourceSalePrice: number;
      price: number;
      sellingPrice: number;
      discountPercent: number;
    }
  | {
      valid: false;
      reason: string;
    };

export const computeCustomerPricing = (input: {
  sourceRegularPrice: number;
  sourceSalePrice: number;
  markupToman: number;
  currencyUnit: "toman" | "rial";
}): PricingResult => {
  const divisor = input.currencyUnit === "rial" ? 10 : 1;
  const sale = Math.round(input.sourceSalePrice / divisor);
  const regular = Math.round(
    (input.sourceRegularPrice > 0
      ? input.sourceRegularPrice
      : input.sourceSalePrice) / divisor,
  );

  if (!Number.isFinite(sale) || sale <= 0) {
    return { valid: false, reason: "zero_or_invalid_price" };
  }

  const effectiveRegular = Math.max(regular, sale);
  const sellingPrice = sale + input.markupToman;
  const price = effectiveRegular + input.markupToman;
  const discountPercent =
    price > sellingPrice
      ? Math.round(((price - sellingPrice) / price) * 100)
      : 0;

  return {
    valid: true,
    sourceRegularPrice: effectiveRegular,
    sourceSalePrice: sale,
    price,
    sellingPrice,
    discountPercent,
  };
};

export const computeSchemaFingerprint = (sample: unknown): string | null => {
  if (!sample || typeof sample !== "object") return null;

  const paths = new Set<string>();
  const walk = (node: unknown, prefix: string, depth: number) => {
    if (depth > 3 || !node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      if (node.length > 0) walk(node[0], `${prefix}[]`, depth + 1);
      return;
    }
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      const next = prefix ? `${prefix}.${k}` : k;
      paths.add(next);
      if (v && typeof v === "object") walk(v, next, depth + 1);
    }
  };

  if (Array.isArray(sample)) {
    for (const item of sample) walk(item, "", 0);
  } else {
    walk(sample, "", 0);
  }
  const sorted = [...paths].sort().join("|");
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(sorted);
  return hasher.digest("hex").slice(0, 16);
};
