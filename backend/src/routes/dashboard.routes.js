const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth');
const dashboardController = require('../controllers/dashboard.controller');

// All dashboard routes require authentication
router.use(authenticate);

// Dashboard routes
router.get('/stats', dashboardController.getDashboardStats);
router.get('/sales', authorize('admin', 'manager'), dashboardController.getSalesAnalytics);
router.get('/inventory', authorize('admin', 'manager'), dashboardController.getInventoryAnalytics);
router.get('/revenue', authorize('admin', 'manager'), dashboardController.getRevenueAnalytics);

module.exports = router;