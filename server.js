

import app from "./app.js"

const PORT = process.env.PORT || 3000;

// Error handling
app.use((err, req, res, next) => {
  console.error('Error details:', {
    message: err.message,
    stack: err.stack,
    code: err.code,
    path: req.path,
    method: req.method,
    body: req.body
  });
  res.status(500).json({ 
    error: err.message || 'Something broke!',
    details: process.env.NODE_ENV === 'development' ? err.stack : undefined
  });
});

// Start server
const server = app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
  console.log(`Test the API: curl http://localhost:${PORT}`);
  console.log(`Optimize product: curl -X POST http://localhost:${PORT}/api/product -H "Content-Type: application/json" -d '{"asin":"B000000000"}'`);
});
