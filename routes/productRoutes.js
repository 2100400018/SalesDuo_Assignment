// routes/productRoutes.js
import express from "express";
import {  getAllProductListing, getProductWithOptimizations, OptimizeProduct } from "../controller/productController.js";

const router = express.Router();



// Optimize product listing
router.post("/product", OptimizeProduct);

router.post("/getAllProductList", getAllProductListing);

// Get optimization history for a product
router.get("/product/:asin/history", getProductWithOptimizations);

export default router;
