import axios from "axios";
import pool from "../config/db.js";

// Safe JSON parse helper
const safeParseJSON = (str, fallback = []) => {
  if (!str) return fallback;
  try {
    return JSON.parse(str);
  } catch {
    return Array.isArray(fallback) ? [str] : str;
  }
};

const JsonParse = (value) => {
  if (!value) return [];
  if (Array.isArray(value)) return value; // already parsed
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    // Fallback: try splitting by comma if it looks like ["item1","item2"]
    return value.replace(/^\[|\]$/g, '') // remove brackets
                .split(/","|","|","|","|","|","|","|"/)
                .map(s => s.replace(/^"|"$/g, '').trim())
                .filter(Boolean);
  }
};


export const getProductWithOptimizations = async (req, res) => {
  const { asin } = req.params; // Use /api/product/:asin

  if (!asin) return res.status(400).json({ error: "ASIN is required" });

  let connection;
  try {
    connection = await pool.getConnection();

    // 1️⃣ Fetch product details
    const [productRows] = await connection.execute(
      `SELECT * FROM product_listings WHERE asin = ?`,
      [asin]
    );

    if (!productRows.length) {
      return res.status(404).json({ error: "Product not found" });
    }

    const product = productRows[0];
    const productObj = {
      id: product.id,
      asin: product.asin,
      title: product.original_title,
      description: product.original_description,
      features: safeParseJSON(product.original_features),
      marketplace: product.marketplace,
      created_at: product.created_at
    };

    // 2️⃣ Fetch optimization history for this product
    const [optimizations] = await connection.execute(
      `SELECT *
       FROM listing_optimizations
       WHERE product_id = ?
       ORDER BY optimization_date DESC`,
      [product.id]
    );

    const optimizationHistory = optimizations.map(opt => ({
      id: opt.id,
      optimized_title: opt.optimized_title,
      optimized_description: opt.optimized_description,
      optimized_features: safeParseJSON(opt.optimized_features),
      seo_keywords: safeParseJSON(opt.seo_keywords),
      optimization_date: opt.optimization_date
    }));

    res.json({
      success: true,
      product: productObj,
      optimization_history: optimizationHistory
    });
  } catch (err) {
    console.error("Error fetching product with optimizations:", err);
    res.status(500).json({
      error: "Failed to fetch product with optimizations",
      details: err.message
    });
  } finally {
    if (connection) connection.release();
  }
};

export const OptimizeProduct = async (req, res) => {
  const { asin } = req.body;
  if (!asin) return res.status(400).json({ error: "ASIN is required" });

  try {
    // -------------------------------
    // 1️⃣ Fetch original product
    // -------------------------------
    const {data:apiData} = await axios.get(process.env.ASINCLOUD_BASE_URL, {
      params: { api_key: process.env.ASINCLOUD_API_KEY, domain: "amazon.com", asin },
    });
    const product = apiData?.data;
    if (!product) return res.status(404).json({ error: "Product not found" });

    const original = {
      asin,
      title: product.title || "",
      description: product.description || "",
      features: product.features || [],
      images: product.main_image_url ? [product.main_image_url] : [],
    };
    // -------------------------------
    // 2️⃣ Generate prompt for Gemini
    // -------------------------------
    const prompt = `
Optimize this Amazon listing:
Title: ${original.title}
Description: ${original.description}
Features: ${original.features.join("\n")}

Return only a JSON object with:
{
  "optimized_title": "...",
  "optimized_features": ["...", "..."],
  "optimized_description": "...",
  "seo_keywords": ["...", "..."]
}
`;

    // -------------------------------
    // 3️⃣ Call Gemini API
    // -------------------------------
    const { data: geminiData } = await axios.post(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent`,
      {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
      },
      { headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GOOGLE_GENAI_API_KEY } }
    );
    let optimizedText = geminiData?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    optimizedText = optimizedText.replace(/```json|```/gi, "").trim();

    let optimized;
    try {
      optimized = JSON.parse(optimizedText);
    } catch {
      return res.status(500).json({ error: "Failed to parse Gemini output", raw: optimizedText });
    }

    // -------------------------------
    // 4️⃣ Save to DB & track history
    // -------------------------------
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();


 const [productResult] = await connection.execute(
  `INSERT INTO product_listings (asin, original_title, original_description, original_features)
   VALUES (?, ?, ?, ?)
   ON DUPLICATE KEY UPDATE
     original_title = VALUES(original_title),
     original_description = VALUES(original_description),
     original_features = VALUES(original_features)`,
  [asin, original.title || "", original.description || "", JSON.stringify(original.features || [])]
);

// Get productId correctly
let productId;
if (productResult.insertId && productResult.insertId !== 0) {
  productId = productResult.insertId; // New row
} else {
  // Row existed → fetch id
  const [rows] = await connection.execute(
    `SELECT id FROM product_listings WHERE asin = ?`,
    [asin]
  );
  productId = rows[0].id;
}

      // Get previous optimization for diff tracking
      const [prevOpt] = await connection.execute(
        `SELECT * FROM listing_optimizations WHERE product_id = ? ORDER BY id DESC LIMIT 1`,
        [productId]
      );
      // Insert new optimization
      const [optimizationResult] = await connection.execute(
        `INSERT INTO listing_optimizations
         (product_id, optimized_title, optimized_description, optimized_features, seo_keywords)
         VALUES (?, ?, ?, ?, ?)`,
        [
          productId,
          optimized.optimized_title,
          optimized.optimized_description,
          JSON.stringify(optimized.optimized_features),
          JSON.stringify(optimized.seo_keywords),
        ]
      );

      const optimizationId = optimizationResult.insertId;

      // Track changes for history
      const changes = prevOpt.length
        ? ["optimized_title", "optimized_description", "optimized_features", "seo_keywords"].reduce((acc, key) => {
            const oldVal = prevOpt[0][key];
            const newVal = optimized[key];
            if (JSON.stringify(oldVal) !== JSON.stringify(newVal)) acc[key] = { old: oldVal, new: newVal };
            return acc;
          }, {})
        : { message: "First optimization entry" };

      await connection.execute(
        `INSERT INTO optimization_history (product_id, optimization_id, changes_made)
         VALUES (?, ?, ?)`,
        [productId, optimizationId, JSON.stringify(changes)]
      );

      await connection.commit();

      // -------------------------------
      // 5️⃣ Send response
      // -------------------------------
      res.json({ success: true, data: { original, optimized, productId, optimizationId, changes } });
    } catch (dbErr) {
      await connection.rollback();
      throw dbErr;
    } finally {
      connection.release();
    }
  } catch (err) {
    console.error("Error:", err?.response?.data || err.message);
    res.status(500).json({ error: "Failed to fetch or optimize product", details: err.message });
  }
};
export const getAllProductListing = async (req, res) => {
  let connection;
  try {
    connection = await pool.getConnection();

    const { page = 1, limit = 20, searchText = "" } = req.body;
    const pageNum = parseInt(page);
    const limitNum = parseInt(limit);
    const offset = (pageNum - 1) * limitNum;
    const searchPattern = `%${searchText}%`;

    // Count total products
    const [countResult] = await connection.execute(
      `SELECT COUNT(*) AS total
       FROM product_listings
       WHERE asin LIKE ? OR original_title LIKE ? OR original_description LIKE ?`,
      [searchPattern, searchPattern, searchPattern]
    );
    const total = countResult[0].total;

    // Fetch products (LIMIT and OFFSET inlined)
    const [products] = await connection.execute(
      `SELECT id, asin, original_title, original_description, original_features, marketplace, created_at
       FROM product_listings
       WHERE asin LIKE ? OR original_title LIKE ? OR original_description LIKE ?
       ORDER BY created_at DESC
       LIMIT ${limitNum} OFFSET ${offset}`,
      [searchPattern, searchPattern, searchPattern] // only placeholders for LIKE
    );

    const data = products.map(p => ({
      id: p.id,
      asin: p.asin,
      title: p.original_title,
      description: p.original_description,
      features: JsonParse(p.original_features),
      marketplace: p.marketplace,
      created_at: p.created_at
    }));

    res.json({
      success: true,
      page: pageNum,
      limit: limitNum,
      total,
      totalPages: Math.ceil(total / limitNum),
      data
    });

  } catch (err) {
    console.error("Error fetching products:", err);
    res.status(500).json({ error: "Failed to fetch products", details: err.message });
  } finally {
    if (connection) connection.release();
  }
};



