const express = require('express');
const mysql = require('mysql2/promise');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const path = require('path');
require('dotenv').config();

// Import utilities
const logger = require('./src/utils/logger');
const { errorHandler } = require('./src/middleware/errorHandler');
const { createTables } = require('./src/config/database');

// Import routes
const authRoutes = require('./src/routes/auth.routes');
const userRoutes = require('./src/routes/user.routes');
const categoryRoutes = require('./src/routes/category.routes');
const productRoutes = require('./src/routes/product.routes');
const supplierRoutes = require('./src/routes/supplier.routes');
const customerRoutes = require('./src/routes/customer.routes');
const saleRoutes = require('./src/routes/sale.routes');
const purchaseRoutes = require('./src/routes/purchase.routes');
const inventoryRoutes = require('./src/routes/inventory.routes');
const expenseRoutes = require('./src/routes/expense.routes');
const reportRoutes = require('./src/routes/report.routes');
const dashboardRoutes = require('./src/routes/dashboard.routes');
const notificationRoutes = require('./src/routes/notification.routes');
const settingRoutes = require('./src/routes/setting.routes');

const app = express();

// Security middleware
app.use(helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" }
}));

// CORS configuration
app.use(cors({
    origin: process.env.FRONTEND_URL || 'http://localhost:3000',
    credentials: true,
    optionsSuccessStatus: 200
}));

// Rate limiting
const limiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 100, // Limit each IP to 100 requests per windowMs
    message: 'Too many requests from this IP, please try again later.'
});

app.use('/api/', limiter);

// Body parsing middleware
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Logging
app.use(morgan('combined', { stream: { write: message => logger.info(message.trim()) } }));

// Static files
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// API Routes
app.use(`${process.env.API_PREFIX}/auth`, authRoutes);
app.use(`${process.env.API_PREFIX}/users`, userRoutes);
app.use(`${process.env.API_PREFIX}/categories`, categoryRoutes);
app.use(`${process.env.API_PREFIX}/products`, productRoutes);
app.use(`${process.env.API_PREFIX}/suppliers`, supplierRoutes);
app.use(`${process.env.API_PREFIX}/customers`, customerRoutes);
app.use(`${process.env.API_PREFIX}/sales`, saleRoutes);
app.use(`${process.env.API_PREFIX}/purchases`, purchaseRoutes);
app.use(`${process.env.API_PREFIX}/inventory`, inventoryRoutes);
app.use(`${process.env.API_PREFIX}/expenses`, expenseRoutes);
app.use(`${process.env.API_PREFIX}/reports`, reportRoutes);
app.use(`${process.env.API_PREFIX}/dashboard`, dashboardRoutes);
app.use(`${process.env.API_PREFIX}/notifications`, notificationRoutes);
app.use(`${process.env.API_PREFIX}/settings`, settingRoutes);

// Health check
app.get('/health', (req, res) => {
    res.status(200).json({ 
        status: 'OK', 
        timestamp: new Date(),
        uptime: process.uptime()
    });
});

// Error handling middleware
app.use(errorHandler);

// 404 handler
app.use((req, res) => {
    res.status(404).json({
        success: false,
        message: 'Route not found'
    });
});

// Initialize database and start server
const PORT = process.env.PORT || 5000;

async function startServer() {
    try {
        // Create database connection pool
        const pool = mysql.createPool({
            host: process.env.DB_HOST,
            port: process.env.DB_PORT,
            user: process.env.DB_USER,
            password: process.env.DB_PASSWORD,
            database: process.env.DB_NAME,
            waitForConnections: true,
            connectionLimit: 10,
            queueLimit: 0,
            enableKeepAlive: true,
            keepAliveInitialDelay: 0
        });

        // Test database connection
        const connection = await pool.getConnection();
        console.log('✅ Database connected successfully');
        
        // Create tables if they don't exist
        await createTables(pool);
        
        connection.release();

        // Store pool in app locals
        app.locals.db = pool;

        // Start server
        app.listen(PORT, () => {
            console.log(`🚀 Server running on port ${PORT}`);
            console.log(`📝 API endpoint: http://localhost:${PORT}${process.env.API_PREFIX}`);
            console.log(`🌍 Environment: ${process.env.NODE_ENV}`);
        });
    } catch (error) {
        console.error('Failed to start server:', error);
        process.exit(1);
    }
}

startServer();

// Graceful shutdown
process.on('SIGTERM', () => {
    console.log('SIGTERM signal received: closing HTTP server');
    app.close(() => {
        console.log('HTTP server closed');
        process.exit(0);
    });
});

module.exports = app;