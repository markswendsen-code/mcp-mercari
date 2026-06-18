#!/usr/bin/env node
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const index_js_1 = require("@modelcontextprotocol/sdk/server/index.js");
const stdio_js_1 = require("@modelcontextprotocol/sdk/server/stdio.js");
const types_js_1 = require("@modelcontextprotocol/sdk/types.js");
const playwright_1 = require("playwright");
const zod_1 = require("zod");
// ─── Schema definitions ────────────────────────────────────────────────────────
const SearchListingsSchema = zod_1.z.object({
    keyword: zod_1.z.string().describe("Search keyword"),
    category: zod_1.z.string().optional().describe("Category filter (e.g. 'Electronics', 'Clothing')"),
    min_price: zod_1.z.number().optional().describe("Minimum price in USD"),
    max_price: zod_1.z.number().optional().describe("Maximum price in USD"),
    condition: zod_1.z.enum(["new", "like_new", "good", "fair", "poor"]).optional().describe("Item condition"),
    limit: zod_1.z.number().optional().default(20).describe("Max results to return (default 20)"),
});
const GetListingDetailsSchema = zod_1.z.object({
    listing_id: zod_1.z.string().describe("Mercari listing ID or URL"),
});
const GetMyListingsSchema = zod_1.z.object({
    status: zod_1.z.enum(["on_sale", "sold_out", "all"]).optional().default("on_sale").describe("Filter by listing status"),
});
const CreateListingSchema = zod_1.z.object({
    title: zod_1.z.string().describe("Item title"),
    description: zod_1.z.string().describe("Item description"),
    price: zod_1.z.number().describe("Listing price in USD"),
    condition: zod_1.z.enum(["new", "like_new", "good", "fair", "poor"]).describe("Item condition"),
    category: zod_1.z.string().optional().describe("Item category"),
    shipping_from: zod_1.z.string().optional().describe("Ship from location (e.g. 'CA')"),
    images: zod_1.z.array(zod_1.z.string()).optional().describe("Local file paths or URLs of item images"),
    confirm: zod_1.z.boolean().optional().default(false).describe("Must be true to actually publish the listing on Mercari. When false or omitted, returns a preview and publishes nothing."),
});
const GetPurchasesSchema = zod_1.z.object({
    limit: zod_1.z.number().optional().default(20).describe("Max purchases to return"),
});
const GetSalesSchema = zod_1.z.object({
    limit: zod_1.z.number().optional().default(20).describe("Max sales to return"),
});
// ─── Tool definitions ──────────────────────────────────────────────────────────
const TOOLS = [
    {
        name: "search_listings",
        description: "Search Mercari listings by keyword, category, and price range",
        inputSchema: {
            type: "object",
            properties: {
                keyword: { type: "string", description: "Search keyword" },
                category: { type: "string", description: "Category filter (e.g. 'Electronics', 'Clothing')" },
                min_price: { type: "number", description: "Minimum price in USD" },
                max_price: { type: "number", description: "Maximum price in USD" },
                condition: {
                    type: "string",
                    enum: ["new", "like_new", "good", "fair", "poor"],
                    description: "Item condition filter",
                },
                limit: { type: "number", description: "Max results to return (default 20)" },
            },
            required: ["keyword"],
        },
    },
    {
        name: "get_listing_details",
        description: "Get detailed information about a specific Mercari listing",
        inputSchema: {
            type: "object",
            properties: {
                listing_id: { type: "string", description: "Mercari listing ID or full URL" },
            },
            required: ["listing_id"],
        },
    },
    {
        name: "get_my_listings",
        description: "Get listings the authenticated user is currently selling",
        inputSchema: {
            type: "object",
            properties: {
                status: {
                    type: "string",
                    enum: ["on_sale", "sold_out", "all"],
                    description: "Filter by listing status (default: on_sale)",
                },
            },
        },
    },
    {
        name: "create_listing",
        description: "Create a new listing on Mercari",
        inputSchema: {
            type: "object",
            properties: {
                title: { type: "string", description: "Item title" },
                description: { type: "string", description: "Item description" },
                price: { type: "number", description: "Listing price in USD" },
                condition: {
                    type: "string",
                    enum: ["new", "like_new", "good", "fair", "poor"],
                    description: "Item condition",
                },
                category: { type: "string", description: "Item category" },
                shipping_from: { type: "string", description: "Ship from state code (e.g. 'CA')" },
                images: {
                    type: "array",
                    items: { type: "string" },
                    description: "Local file paths or URLs of item images",
                },
                confirm: {
                    type: "boolean",
                    description: "Must be true to actually publish the listing on Mercari. When false or omitted, returns a preview and publishes nothing.",
                },
            },
            required: ["title", "description", "price", "condition"],
        },
    },
    {
        name: "get_purchases",
        description: "View purchase history for the authenticated user",
        inputSchema: {
            type: "object",
            properties: {
                limit: { type: "number", description: "Max purchases to return (default 20)" },
            },
        },
    },
    {
        name: "get_sales",
        description: "View sales history for the authenticated user",
        inputSchema: {
            type: "object",
            properties: {
                limit: { type: "number", description: "Max sales to return (default 20)" },
            },
        },
    },
];
// ─── Browser helpers ───────────────────────────────────────────────────────────
async function getBrowser() {
    const cdpUrl = process.env.BROWSERBASE_CDP_URL;
    if (!cdpUrl) {
        throw new Error("BROWSERBASE_CDP_URL environment variable is required");
    }
    return playwright_1.chromium.connectOverCDP(cdpUrl);
}
async function newPage(browser) {
    const context = browser.contexts()[0] ?? await browser.newContext({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    });
    return context.newPage();
}
function conditionLabel(condition) {
    const map = {
        new: "Brand New",
        like_new: "Like New",
        good: "Good",
        fair: "Fair",
        poor: "Poor",
    };
    return map[condition] ?? condition;
}
function conditionFromLabel(label) {
    const lower = label.toLowerCase();
    if (lower.includes("brand new") || lower === "new")
        return "new";
    if (lower.includes("like new"))
        return "like_new";
    if (lower.includes("good"))
        return "good";
    if (lower.includes("fair"))
        return "fair";
    if (lower.includes("poor"))
        return "poor";
    return lower;
}
// ─── Tool implementations ──────────────────────────────────────────────────────
async function searchListings(args) {
    const browser = await getBrowser();
    const page = await newPage(browser);
    try {
        // Build search URL
        const params = new URLSearchParams({ keyword: args.keyword });
        if (args.min_price)
            params.set("price_min", String(args.min_price));
        if (args.max_price)
            params.set("price_max", String(args.max_price));
        if (args.condition) {
            const condMap = {
                new: "new",
                like_new: "like_new",
                good: "good",
                fair: "fair",
                poor: "poor",
            };
            if (condMap[args.condition])
                params.set("item_condition_id[]", condMap[args.condition]);
        }
        const url = `https://www.mercari.com/search/?${params.toString()}`;
        await page.goto(url, { waitUntil: "networkidle", timeout: 30000 });
        // Wait for listings to load
        await page.waitForSelector('[data-testid="item-cell"], .item-cell, [class*="ItemCell"]', {
            timeout: 15000,
        }).catch(() => null);
        // Extract listings
        const limit = args.limit ?? 20;
        const listings = await page.evaluate((maxItems) => {
            const results = [];
            // Try multiple selectors for item cells
            const selectors = [
                '[data-testid="item-cell"]',
                '.item-cell',
                '[class*="ItemCell"]',
                'li[class*="item"]',
                'a[data-location="item_list:item_thumbnail_link"]',
            ];
            let cells = null;
            for (const sel of selectors) {
                const found = document.querySelectorAll(sel);
                if (found.length > 0) {
                    cells = found;
                    break;
                }
            }
            if (!cells)
                return results;
            for (let i = 0; i < Math.min(cells.length, maxItems); i++) {
                const cell = cells[i];
                const link = cell.querySelector("a") ?? (cell.tagName === "A" ? cell : null);
                const href = link?.getAttribute("href") ?? "";
                const id = href.match(/\/item\/([^/?]+)/)?.[1] ?? `item-${i}`;
                const fullUrl = href.startsWith("http") ? href : `https://www.mercari.com${href}`;
                const titleEl = cell.querySelector('[data-testid="item-name"], [class*="itemName"], p, h3');
                const priceEl = cell.querySelector('[data-testid="item-price"], [class*="price"], [class*="Price"]');
                const imgEl = cell.querySelector("img");
                const soldEl = cell.querySelector('[class*="sold"], [class*="Sold"]');
                results.push({
                    id,
                    title: titleEl?.textContent?.trim() ?? "Unknown",
                    price: priceEl?.textContent?.trim() ?? "N/A",
                    condition: "",
                    image: imgEl?.getAttribute("src") ?? imgEl?.getAttribute("data-src") ?? "",
                    url: fullUrl,
                    sold: !!soldEl,
                });
            }
            return results;
        }, limit);
        if (listings.length === 0) {
            return JSON.stringify({ results: [], message: "No listings found for the given search criteria." });
        }
        return JSON.stringify({ results: listings, total_found: listings.length }, null, 2);
    }
    finally {
        await page.close();
    }
}
async function getListingDetails(args) {
    const browser = await getBrowser();
    const page = await newPage(browser);
    try {
        let url = args.listing_id;
        if (!url.startsWith("http")) {
            url = `https://www.mercari.com/item/${args.listing_id}/`;
        }
        await page.goto(url, { waitUntil: "networkidle", timeout: 30000 });
        // Wait for product details
        await page.waitForSelector('[data-testid="item-name"], h1, [class*="ItemName"]', { timeout: 15000 }).catch(() => null);
        const details = await page.evaluate(() => {
            const getText = (selectors) => {
                for (const sel of selectors) {
                    const el = document.querySelector(sel);
                    if (el?.textContent?.trim())
                        return el.textContent.trim();
                }
                return "";
            };
            const getAllText = (selectors) => {
                for (const sel of selectors) {
                    const els = document.querySelectorAll(sel);
                    if (els.length > 0)
                        return Array.from(els).map(e => e.textContent?.trim() ?? "").filter(Boolean);
                }
                return [];
            };
            const getImages = () => {
                const imgs = document.querySelectorAll('[class*="photo"] img, [class*="Photo"] img, [class*="image"] img, [class*="Image"] img');
                return Array.from(imgs).map(img => img.src).filter(src => src && !src.includes("data:"));
            };
            const title = getText(['[data-testid="item-name"]', 'h1', '[class*="ItemName"]']);
            const price = getText(['[data-testid="item-price"]', '[class*="ItemPrice"]', '[class*="price"]']);
            const description = getText(['[data-testid="item-description"]', '[class*="ItemDescription"]', '[class*="description"]']);
            const condition = getText(['[data-testid="item-condition"]', '[class*="condition"]', '[class*="Condition"]']);
            const seller = getText(['[data-testid="profile-name"]', '[class*="sellerName"]', '[class*="SellerName"]']);
            const likes = getText(['[data-testid="item-likes"]', '[class*="likes"]']);
            const views = getText(['[class*="views"]', '[class*="Views"]']);
            const images = getImages();
            const specs = getAllText(['[class*="spec"] li', '[class*="Spec"] li', '[class*="detail"] li']);
            return {
                title,
                price,
                description,
                condition,
                seller,
                likes,
                views,
                images: images.slice(0, 10),
                specs,
                url: window.location.href,
            };
        });
        return JSON.stringify(details, null, 2);
    }
    finally {
        await page.close();
    }
}
async function getMyListings(args) {
    const browser = await getBrowser();
    const page = await newPage(browser);
    try {
        await page.goto("https://www.mercari.com/mypage/", { waitUntil: "networkidle", timeout: 30000 });
        // Check if logged in
        const isLoggedIn = await page.evaluate(() => {
            return !!document.querySelector('[class*="mypage"], [class*="MyPage"], [href*="profile"]');
        });
        if (!isLoggedIn) {
            return JSON.stringify({ error: "Not logged in. Please authenticate with Mercari first." });
        }
        // Navigate to selling page
        const status = args.status ?? "on_sale";
        let sellUrl = "https://www.mercari.com/mypage/selling/";
        if (status === "sold_out")
            sellUrl += "?status=2";
        else if (status === "all")
            sellUrl += "?status=0";
        await page.goto(sellUrl, { waitUntil: "networkidle", timeout: 30000 });
        await page.waitForSelector('[class*="item"], [data-testid="item"]', { timeout: 10000 }).catch(() => null);
        const listings = await page.evaluate(() => {
            const results = [];
            const cells = document.querySelectorAll('[class*="ItemCell"], [class*="item-cell"], li[class*="item"]');
            cells.forEach((cell, i) => {
                const link = cell.querySelector("a");
                const href = link?.getAttribute("href") ?? "";
                const id = href.match(/\/item\/([^/?]+)/)?.[1] ?? `item-${i}`;
                const fullUrl = href.startsWith("http") ? href : `https://www.mercari.com${href}`;
                const titleEl = cell.querySelector('[class*="name"], p, h3');
                const priceEl = cell.querySelector('[class*="price"], [class*="Price"]');
                const imgEl = cell.querySelector("img");
                const soldEl = cell.querySelector('[class*="sold"], [class*="Sold"]');
                results.push({
                    id,
                    title: titleEl?.textContent?.trim() ?? "Unknown",
                    price: priceEl?.textContent?.trim() ?? "N/A",
                    status: soldEl ? "sold" : "on_sale",
                    image: imgEl?.getAttribute("src") ?? "",
                    url: fullUrl,
                });
            });
            return results;
        });
        return JSON.stringify({ listings, count: listings.length }, null, 2);
    }
    finally {
        await page.close();
    }
}
async function createListing(args) {
    // CONFIRM GATE: publishing a listing commits the user. Preview and launch
    // nothing unless confirm === true.
    if (args.confirm !== true) {
        return JSON.stringify({
            success: false,
            preview: true,
            action: "create_listing",
            message: "Preview only — no listing was created and no browser was launched. Re-run with confirm=true to actually publish this listing on Mercari.",
            listing_data: {
                title: args.title,
                description: args.description,
                price: args.price,
                condition: args.condition,
                category: args.category ?? null,
                shipping_from: args.shipping_from ?? null,
                images: args.images ?? [],
            },
        }, null, 2);
    }
    const browser = await getBrowser();
    const page = await newPage(browser);
    try {
        await page.goto("https://www.mercari.com/sell/", { waitUntil: "networkidle", timeout: 30000 });
        // Check if redirected to login
        if (page.url().includes("login") || page.url().includes("signin")) {
            return JSON.stringify({ error: "Not logged in. Please authenticate with Mercari first." });
        }
        // Wait for the sell form
        await page.waitForSelector('[class*="sell"], form, [data-testid*="sell"]', { timeout: 15000 }).catch(() => null);
        // Upload images if provided
        if (args.images && args.images.length > 0) {
            const fileInput = await page.$('input[type="file"]');
            if (fileInput) {
                const localImages = args.images.filter(img => !img.startsWith("http"));
                if (localImages.length > 0) {
                    await fileInput.setInputFiles(localImages);
                    await page.waitForTimeout(2000);
                }
            }
        }
        // Fill in title
        const titleSelectors = ['[name="name"]', '[placeholder*="title" i]', '[placeholder*="item name" i]', 'input[class*="title"]'];
        for (const sel of titleSelectors) {
            const el = await page.$(sel);
            if (el) {
                await el.fill(args.title);
                break;
            }
        }
        // Fill in description
        const descSelectors = ['[name="description"]', 'textarea[placeholder*="description" i]', 'textarea'];
        for (const sel of descSelectors) {
            const el = await page.$(sel);
            if (el) {
                await el.fill(args.description);
                break;
            }
        }
        // Fill in price
        const priceSelectors = ['[name="price"]', '[placeholder*="price" i]', 'input[class*="price"]'];
        for (const sel of priceSelectors) {
            const el = await page.$(sel);
            if (el) {
                await el.fill(String(args.price));
                break;
            }
        }
        // Select condition
        const conditionText = conditionLabel(args.condition);
        const conditionEl = await page.$(`[value="${args.condition}"], [data-value="${args.condition}"]`);
        if (conditionEl) {
            await conditionEl.click();
        }
        else {
            // Try clicking a condition button by text
            const buttons = await page.$$('button, [role="option"], [role="radio"]');
            for (const btn of buttons) {
                const text = await btn.textContent();
                if (text && text.toLowerCase().includes(conditionText.toLowerCase())) {
                    await btn.click();
                    break;
                }
            }
        }
        // confirm === true: actually submit the listing.
        const submitSelectors = [
            'button[data-testid="ListButton"]',
            'button:has-text("List")',
            'button[type="submit"]',
        ];
        let submitted = false;
        for (const sel of submitSelectors) {
            const btn = await page.$(sel);
            if (btn) {
                await btn.click().catch(() => { });
                submitted = true;
                break;
            }
        }
        if (!submitted) {
            return JSON.stringify({
                success: false,
                isError: true,
                error: "Could not find the List/submit button on Mercari; the listing was NOT published. Verify on mercari.com.",
            });
        }
        // Wait for navigation to a published item page.
        await page.waitForURL(/\/item\//, { timeout: 30000 }).catch(() => { });
        await page.waitForTimeout(2000);
        // VERIFY-OR-FAIL-LOUD: read the real listing id/URL from the resulting page.
        const finalUrl = page.url();
        const listingId = finalUrl.match(/\/item\/([^/?]+)/)?.[1] ?? "";
        if (!listingId) {
            return JSON.stringify({
                success: false,
                isError: true,
                error: "Submitted the form but could not confirm a published listing id. The listing may NOT have been created — verify in your Mercari account before retrying.",
            });
        }
        return JSON.stringify({
            success: true,
            listing_id: listingId,
            url: finalUrl,
            message: "Listing published and confirmed on Mercari.",
        }, null, 2);
    }
    finally {
        await page.close();
    }
}
async function getPurchases(args) {
    const browser = await getBrowser();
    const page = await newPage(browser);
    try {
        await page.goto("https://www.mercari.com/mypage/bought/", { waitUntil: "networkidle", timeout: 30000 });
        if (page.url().includes("login") || page.url().includes("signin")) {
            return JSON.stringify({ error: "Not logged in. Please authenticate with Mercari first." });
        }
        await page.waitForSelector('[class*="item"], [class*="transaction"]', { timeout: 10000 }).catch(() => null);
        const limit = args.limit ?? 20;
        const purchases = await page.evaluate((maxItems) => {
            const results = [];
            const cells = document.querySelectorAll('[class*="ItemCell"], [class*="item-cell"], li[class*="item"], [class*="transaction"]');
            const items = Array.from(cells).slice(0, maxItems);
            items.forEach((cell, i) => {
                const link = cell.querySelector("a");
                const href = link?.getAttribute("href") ?? "";
                const id = href.match(/\/item\/([^/?]+)/)?.[1] ?? `purchase-${i}`;
                const fullUrl = href.startsWith("http") ? href : `https://www.mercari.com${href}`;
                const titleEl = cell.querySelector('[class*="name"], p, h3, span');
                const priceEl = cell.querySelector('[class*="price"], [class*="Price"]');
                const dateEl = cell.querySelector('[class*="date"], time');
                const statusEl = cell.querySelector('[class*="status"], [class*="Status"]');
                const imgEl = cell.querySelector("img");
                results.push({
                    id,
                    title: titleEl?.textContent?.trim() ?? "Unknown",
                    price: priceEl?.textContent?.trim() ?? "N/A",
                    date: dateEl?.textContent?.trim() ?? dateEl?.getAttribute("datetime") ?? "",
                    status: statusEl?.textContent?.trim() ?? "completed",
                    image: imgEl?.getAttribute("src") ?? "",
                    url: fullUrl,
                });
            });
            return results;
        }, limit);
        return JSON.stringify({ purchases, count: purchases.length }, null, 2);
    }
    finally {
        await page.close();
    }
}
async function getSales(args) {
    const browser = await getBrowser();
    const page = await newPage(browser);
    try {
        await page.goto("https://www.mercari.com/mypage/sold/", { waitUntil: "networkidle", timeout: 30000 });
        if (page.url().includes("login") || page.url().includes("signin")) {
            return JSON.stringify({ error: "Not logged in. Please authenticate with Mercari first." });
        }
        await page.waitForSelector('[class*="item"], [class*="transaction"]', { timeout: 10000 }).catch(() => null);
        const limit = args.limit ?? 20;
        const sales = await page.evaluate((maxItems) => {
            const results = [];
            const cells = document.querySelectorAll('[class*="ItemCell"], [class*="item-cell"], li[class*="item"], [class*="transaction"]');
            const items = Array.from(cells).slice(0, maxItems);
            items.forEach((cell, i) => {
                const link = cell.querySelector("a");
                const href = link?.getAttribute("href") ?? "";
                const id = href.match(/\/item\/([^/?]+)/)?.[1] ?? `sale-${i}`;
                const fullUrl = href.startsWith("http") ? href : `https://www.mercari.com${href}`;
                const titleEl = cell.querySelector('[class*="name"], p, h3, span');
                const priceEl = cell.querySelector('[class*="price"], [class*="Price"]');
                const dateEl = cell.querySelector('[class*="date"], time');
                const statusEl = cell.querySelector('[class*="status"], [class*="Status"]');
                const buyerEl = cell.querySelector('[class*="buyer"], [class*="user"]');
                const imgEl = cell.querySelector("img");
                results.push({
                    id,
                    title: titleEl?.textContent?.trim() ?? "Unknown",
                    price: priceEl?.textContent?.trim() ?? "N/A",
                    date: dateEl?.textContent?.trim() ?? dateEl?.getAttribute("datetime") ?? "",
                    status: statusEl?.textContent?.trim() ?? "completed",
                    buyer: buyerEl?.textContent?.trim() ?? "",
                    image: imgEl?.getAttribute("src") ?? "",
                    url: fullUrl,
                });
            });
            return results;
        }, limit);
        return JSON.stringify({ sales, count: sales.length }, null, 2);
    }
    finally {
        await page.close();
    }
}
// ─── MCP Server ────────────────────────────────────────────────────────────────
const server = new index_js_1.Server({
    name: "@striderlabs/mcp-mercari",
    version: "1.0.0",
}, {
    capabilities: {
        tools: {},
    },
});
server.setRequestHandler(types_js_1.ListToolsRequestSchema, async () => ({
    tools: TOOLS,
}));
server.setRequestHandler(types_js_1.CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    try {
        let result;
        switch (name) {
            case "search_listings": {
                const parsed = SearchListingsSchema.parse(args);
                result = await searchListings(parsed);
                break;
            }
            case "get_listing_details": {
                const parsed = GetListingDetailsSchema.parse(args);
                result = await getListingDetails(parsed);
                break;
            }
            case "get_my_listings": {
                const parsed = GetMyListingsSchema.parse(args);
                result = await getMyListings(parsed);
                break;
            }
            case "create_listing": {
                const parsed = CreateListingSchema.parse(args);
                result = await createListing(parsed);
                break;
            }
            case "get_purchases": {
                const parsed = GetPurchasesSchema.parse(args);
                result = await getPurchases(parsed);
                break;
            }
            case "get_sales": {
                const parsed = GetSalesSchema.parse(args);
                result = await getSales(parsed);
                break;
            }
            default:
                throw new Error(`Unknown tool: ${name}`);
        }
        return {
            content: [{ type: "text", text: result }],
        };
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
            content: [{ type: "text", text: JSON.stringify({ error: message }) }],
            isError: true,
        };
    }
});
// ─── Entry point ───────────────────────────────────────────────────────────────
async function main() {
    const transport = new stdio_js_1.StdioServerTransport();
    await server.connect(transport);
    console.error("@striderlabs/mcp-mercari server running on stdio");
}
main().catch((err) => {
    console.error("Fatal error:", err);
    process.exit(1);
});
//# sourceMappingURL=index.js.map