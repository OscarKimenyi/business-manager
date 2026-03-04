const { executeQuery } = require('../config/database');
const { AppError } = require('../middleware/errorHandler');

const getDashboardStats = async (req, res, next) => {
    try {
        const today = new Date().toISOString().split('T')[0];
        const startOfWeek = new Date();
        startOfWeek.setDate(startOfWeek.getDate() - startOfWeek.getDay());
        const startOfMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
        const startOfYear = new Date(new Date().getFullYear(), 0, 1);

        // Get total products
        const [totalProducts] = await executeQuery(
            'SELECT COUNT(*) as count FROM products WHERE deleted_at IS NULL'
        );

        // Get low stock products
        const [lowStockProducts] = await executeQuery(
            `SELECT COUNT(*) as count FROM products 
             WHERE quantity <= reorder_level AND deleted_at IS NULL`
        );

        // Get today's sales
        const [todaySales] = await executeQuery(
            `SELECT COUNT(*) as count, COALESCE(SUM(total), 0) as total 
             FROM sales WHERE DATE(created_at) = ?`,
            [today]
        );

        // Get week's sales
        const [weekSales] = await executeQuery(
            `SELECT COALESCE(SUM(total), 0) as total 
             FROM sales WHERE created_at >= ?`,
            [startOfWeek]
        );

        // Get month's sales
        const [monthSales] = await executeQuery(
            `SELECT COALESCE(SUM(total), 0) as total 
             FROM sales WHERE created_at >= ?`,
            [startOfMonth]
        );

        // Get today's expenses
        const [todayExpenses] = await executeQuery(
            `SELECT COALESCE(SUM(amount), 0) as total 
             FROM expenses WHERE DATE(expense_date) = ?`,
            [today]
        );

        // Get month's expenses
        const [monthExpenses] = await executeQuery(
            `SELECT COALESCE(SUM(amount), 0) as total 
             FROM expenses WHERE expense_date >= ?`,
            [startOfMonth]
        );

        // Get total customers
        const [totalCustomers] = await executeQuery(
            'SELECT COUNT(*) as count FROM customers WHERE deleted_at IS NULL'
        );

        // Get recent transactions
        const recentTransactions = await executeQuery(
            `SELECT s.id, s.invoice_number, s.total, s.payment_method, s.created_at,
                    c.name as customer_name, u.name as cashier_name
             FROM sales s
             LEFT JOIN customers c ON s.customer_id = c.id
             LEFT JOIN users u ON s.user_id = u.id
             ORDER BY s.created_at DESC
             LIMIT 10`
        );

        // Get top selling products
        const topProducts = await executeQuery(
            `SELECT p.id, p.name, p.sku, p.selling_price,
                    SUM(si.quantity) as total_sold,
                    SUM(si.total) as revenue
             FROM sale_items si
             JOIN products p ON si.product_id = p.id
             JOIN sales s ON si.sale_id = s.id
             WHERE s.created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)
             GROUP BY p.id, p.name, p.sku, p.selling_price
             ORDER BY total_sold DESC
             LIMIT 10`
        );

        // Get sales chart data (last 7 days)
        const salesChart = await executeQuery(
            `SELECT DATE(created_at) as date, 
                    COUNT(*) as count,
                    COALESCE(SUM(total), 0) as total
             FROM sales
             WHERE created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)
             GROUP BY DATE(created_at)
             ORDER BY date`
        );

        // Get revenue vs expense (last 6 months)
        const revenueVsExpense = await executeQuery(
            `SELECT 
                DATE_FORMAT(date, '%Y-%m') as month,
                COALESCE(SUM(revenue), 0) as revenue,
                COALESCE(SUM(expense), 0) as expense
             FROM (
                SELECT DATE_FORMAT(created_at, '%Y-%m-01') as date, total as revenue, 0 as expense
                FROM sales
                WHERE created_at >= DATE_SUB(NOW(), INTERVAL 6 MONTH)
                UNION ALL
                SELECT DATE_FORMAT(expense_date, '%Y-%m-01') as date, 0 as revenue, amount as expense
                FROM expenses
                WHERE expense_date >= DATE_SUB(NOW(), INTERVAL 6 MONTH)
             ) AS combined
             GROUP BY DATE_FORMAT(date, '%Y-%m')
             ORDER BY month`
        );

        // Get low stock alerts
        const lowStockAlerts = await executeQuery(
            `SELECT p.id, p.name, p.sku, p.quantity, p.reorder_level,
                    c.name as category_name, s.company_name as supplier_name
             FROM products p
             LEFT JOIN categories c ON p.category_id = c.id
             LEFT JOIN suppliers s ON p.supplier_id = s.id
             WHERE p.quantity <= p.reorder_level AND p.deleted_at IS NULL
             ORDER BY p.quantity ASC
             LIMIT 10`
        );

        // Get today's summary
        const todaySummary = {
            sales: todaySales[0],
            expenses: todayExpenses[0].total,
            profit: todaySales[0].total - todayExpenses[0].total
        };

        res.json({
            success: true,
            data: {
                summary: {
                    totalProducts: totalProducts[0].count,
                    lowStockProducts: lowStockProducts[0].count,
                    totalCustomers: totalCustomers[0].count,
                    todaySales: todaySummary,
                    weekSales: weekSales[0].total,
                    monthSales: monthSales[0].total,
                    monthExpenses: monthExpenses[0].total
                },
                recentTransactions,
                topProducts,
                salesChart,
                revenueVsExpense,
                lowStockAlerts
            }
        });
    } catch (error) {
        next(error);
    }
};

const getSalesAnalytics = async (req, res, next) => {
    try {
        const { period = 'month' } = req.query;
        
        let groupBy, dateFormat;
        let startDate = new Date();
        
        switch(period) {
            case 'week':
                groupBy = 'DATE(created_at)';
                dateFormat = '%Y-%m-%d';
                startDate.setDate(startDate.getDate() - 7);
                break;
            case 'month':
                groupBy = 'DATE(created_at)';
                dateFormat = '%Y-%m-%d';
                startDate.setMonth(startDate.getMonth() - 1);
                break;
            case 'year':
                groupBy = 'DATE_FORMAT(created_at, "%Y-%m")';
                dateFormat = '%Y-%m';
                startDate.setFullYear(startDate.getFullYear() - 1);
                break;
            default:
                groupBy = 'DATE(created_at)';
                dateFormat = '%Y-%m-%d';
                startDate.setMonth(startDate.getMonth() - 1);
        }

        const salesData = await executeQuery(
            `SELECT 
                ${groupBy} as date,
                COUNT(*) as transaction_count,
                COALESCE(SUM(total), 0) as total_sales,
                COALESCE(AVG(total), 0) as average_sale,
                COUNT(DISTINCT customer_id) as unique_customers
             FROM sales
             WHERE created_at >= ?
             GROUP BY ${groupBy}
             ORDER BY date`,
            [startDate]
        );

        // Get payment method breakdown
        const paymentMethods = await executeQuery(
            `SELECT 
                payment_method,
                COUNT(*) as count,
                COALESCE(SUM(total), 0) as total
             FROM sales
             WHERE created_at >= ?
             GROUP BY payment_method`,
            [startDate]
        );

        res.json({
            success: true,
            data: {
                period,
                salesData,
                paymentMethods
            }
        });
    } catch (error) {
        next(error);
    }
};

const getInventoryAnalytics = async (req, res, next) => {
    try {
        // Category distribution
        const categoryDistribution = await executeQuery(
            `SELECT c.id, c.name, COUNT(p.id) as product_count,
                    COALESCE(SUM(p.quantity), 0) as total_stock,
                    COALESCE(SUM(p.quantity * p.cost_price), 0) as inventory_value
             FROM categories c
             LEFT JOIN products p ON c.id = p.category_id AND p.deleted_at IS NULL
             WHERE c.deleted_at IS NULL
             GROUP BY c.id, c.name`
        );

        // Stock movement summary
        const stockMovements = await executeQuery(
            `SELECT 
                type,
                COUNT(*) as total_movements,
                SUM(quantity) as total_quantity
             FROM stock_movements
             WHERE created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)
             GROUP BY type`
        );

        // Top suppliers by product count
        const topSuppliers = await executeQuery(
            `SELECT s.id, s.company_name,
                    COUNT(p.id) as product_count,
                    COALESCE(SUM(p.quantity), 0) as total_stock,
                    COALESCE(SUM(p.quantity * p.cost_price), 0) as inventory_value
             FROM suppliers s
             LEFT JOIN products p ON s.id = p.supplier_id AND p.deleted_at IS NULL
             WHERE s.deleted_at IS NULL
             GROUP BY s.id, s.company_name
             ORDER BY inventory_value DESC
             LIMIT 10`
        );

        res.json({
            success: true,
            data: {
                categoryDistribution,
                stockMovements,
                topSuppliers
            }
        });
    } catch (error) {
        next(error);
    }
};

const getRevenueAnalytics = async (req, res, next) => {
    try {
        const { startDate, endDate } = req.query;

        // Daily revenue vs expense
        const dailyData = await executeQuery(
            `SELECT 
                date,
                COALESCE(SUM(revenue), 0) as revenue,
                COALESCE(SUM(expense), 0) as expense,
                COALESCE(SUM(revenue), 0) - COALESCE(SUM(expense), 0) as profit
             FROM (
                SELECT DATE(created_at) as date, total as revenue, 0 as expense
                FROM sales
                WHERE created_at BETWEEN ? AND ?
                UNION ALL
                SELECT DATE(expense_date) as date, 0 as revenue, amount as expense
                FROM expenses
                WHERE expense_date BETWEEN ? AND ?
             ) AS combined
             GROUP BY date
             ORDER BY date`,
            [startDate, endDate, startDate, endDate]
        );

        // Profit margin by product category
        const profitByCategory = await executeQuery(
            `SELECT 
                c.id, c.name,
                COUNT(DISTINCT p.id) as products_sold,
                COALESCE(SUM(si.quantity), 0) as units_sold,
                COALESCE(SUM(si.total), 0) as revenue,
                COALESCE(SUM(si.quantity * p.cost_price), 0) as cost,
                COALESCE(SUM(si.total) - SUM(si.quantity * p.cost_price), 0) as profit
             FROM categories c
             LEFT JOIN products p ON c.id = p.category_id
             LEFT JOIN sale_items si ON p.id = si.product_id
             LEFT JOIN sales s ON si.sale_id = s.id
             WHERE s.created_at BETWEEN ? AND ?
                OR s.created_at IS NULL
             GROUP BY c.id, c.name
             HAVING products_sold > 0
             ORDER BY profit DESC`,
            [startDate, endDate]
        );

        res.json({
            success: true,
            data: {
                dailyData,
                profitByCategory
            }
        });
    } catch (error) {
        next(error);
    }
};

module.exports = {
    getDashboardStats,
    getSalesAnalytics,
    getInventoryAnalytics,
    getRevenueAnalytics
};