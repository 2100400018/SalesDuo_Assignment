// app.js
import express from "express";
import cors from "cors";
import productRoutes from "./routes/productRoutes.js";
import dotenv from "dotenv";
dotenv.config();

const app = express();

// Middleware
app.use(cors()); // Enable cross-origin requests
app.use(express.json()); // Parse JSON bodies
app.use(express.urlencoded({ extended: true })); // Parse URL-encoded bodies

// Logging middleware
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} - ${req.method} ${req.url}`);
  next();
});

// Basic route to verify API is working
app.get('/', (req, res) => {
  res.json({ message: 'Welcome to the Amazon Product Optimization API' });
});

// Routes
app.use("/api", productRoutes);

export default app;
