const { v4: uuidv4 } = require('uuid');
const { validationResult } = require('express-validator');
const { executeQuery, executeTransaction } = require('../config/database');
const { AppError } = require('../middleware/errorHandler');
const { logActivity } = require('../services/activity.service');
const { generateBarcode } = require('../services/barcode.service');
const { uploadImage } = require('../services/image.service');
const csv = require('csv-parser');
const fs = require('fs');
const path = require('path');

const getProducts = async (req, res, next) => {
    try {
        const {
            page = 1,
            limit = 10,
            search = '',
            category_id,
            supplier_id,
            is_active,
            sort_by = 'created_at',
            sort_order = 'DESC'
        } = req.query;

        const offset = (page - 1) * limit;

        // Build query
        let query = `
            SELECT p.*, 
                   c.name as category_name,
                   c.uuid as category_uuid,
                   s.company_name as supplier_name,
                   s.uuid as supplier_uuid
            FROM products p
            LEFT JOIN categories c ON p.category_id = c.id
            LEFT JOIN suppliers s ON p.supplier_id = s.id
            WHERE p.deleted_at IS NULL
        `;

        const queryParams = [];

        if (search) {
            query += ` AND (p.name LIKE ? OR p.sku LIKE ? OR p.barcode LIKE ?)`;
            const searchTerm = `%${search}%`;
            queryParams.push(searchTerm, searchTerm, searchTerm);
        }

        if (category_id) {
            query += ` AND p.category_id = ?`;
            queryParams.push(category_id);
        }

        if (supplier_id) {
            query += ` AND p.supplier_id = ?`;
            queryParams.push(supplier_id);
        }

        if (is_active !== undefined) {
            query += ` AND p.is_active = ?`;
            queryParams.push(is_active);
        }

        // Get total count
        const countQuery = query.replace(
            'SELECT p.*, c.name as category_name, c.uuid as category_uuid, s.company_name as supplier_name, s.uuid as supplier_uuid',
            'SELECT COUNT(*) as total'
        );
        
        const [countResult] = await executeQuery(countQuery, queryParams);
        const total = countResult.total;

        // Add sorting and pagination
        query += ` ORDER BY p.${sort_by} ${sort_order} LIMIT ? OFFSET ?`;
        queryParams.push(parseInt(limit), parseInt(offset));

        const products = await executeQuery(query, queryParams);

        res.json({
            success: true,
            data: {
                products,
                pagination: {
                    page: parseInt(page),
                    limit: parseInt(limit),
                    total,
                    pages: Math.ceil(total / limit)
                }
            }
        });
    } catch (error) {
        next(error);
    }
};

const getProductById = async (req, res, next) => {
    try {
        const { id } = req.params;

        const products = await executeQuery(
            `SELECT p.*, 
                    c.name as category_name,
                    c.uuid as category_uuid,
                    s.company_name as supplier_name,
                    s.uuid as supplier_uuid
             FROM products p
             LEFT JOIN categories c ON p.category_id = c.id
             LEFT JOIN suppliers s ON p.supplier_id = s.id
             WHERE p.uuid = ? AND p.deleted_at IS NULL`,
            [id]
        );

        if (!products.length) {
            return res.status(404).json({
                success: false,
                message: 'Product not found'
            });
        }

        // Get stock movement history
        const stockMovements = await executeQuery(
            `SELECT * FROM stock_movements 
             WHERE product_id = ? 
             ORDER BY created_at DESC 
             LIMIT 20`,
            [products[0].id]
        );

        res.json({
            success: true,
            data: {
                ...products[0],
                stock_movements: stockMovements
            }
        });
    } catch (error) {
        next(error);
    }
};

const createProduct = async (req, res, next) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({
                success: false,
                errors: errors.array()
            });
        }

        const {
            name,
            sku,
            category_id,
            supplier_id,
            cost_price,
            selling_price,
            quantity = 0,
            reorder_level = 10,
            description,
            weight,
            weight_unit,
            is_active = true
        } = req.body;

        // Check if SKU already exists
        const existingProducts = await executeQuery(
            'SELECT id FROM products WHERE sku = ? AND deleted_at IS NULL',
            [sku]
        );

        if (existingProducts.length > 0) {
            return res.status(400).json({
                success: false,
                message: 'Product with this SKU already exists'
            });
        }

        // Generate barcode
        const barcode = await generateBarcode(sku);

        // Handle image upload if present
        let imagePath = null;
        if (req.file) {
            imagePath = await uploadImage(req.file, 'products');
        }

        const productUuid = uuidv4();

        // Start transaction
        const queries = [
            {
                sql: `INSERT INTO products (
                    uuid, name, sku, barcode, category_id, supplier_id,
                    cost_price, selling_price, quantity, reorder_level,
                    description, weight, weight_unit, image, is_active, created_by
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                params: [
                    productUuid, name, sku, barcode, category_id, supplier_id,
                    cost_price, selling_price, quantity, reorder_level,
                    description, weight, weight_unit, imagePath, is_active, req.user.id
                ]
            }
        ];

        // If initial quantity > 0, create stock movement
        if (parseInt(quantity) > 0) {
            queries.push({
                sql: `INSERT INTO stock_movements (
                    uuid, product_id, type, quantity, previous_quantity, 
                    new_quantity, reference_type, notes, created_by
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                params: [
                    uuidv4(), 'LAST_INSERT_ID()', 'purchase', quantity,
                    0, quantity, 'initial', 'Initial stock', req.user.id
                ]
            });
        }

        const results = await executeTransaction(queries);
        const productId = results[0].insertId;

        // Log activity
        await logActivity({
            user_id: req.user.id,
            action: 'PRODUCT_CREATED',
            entity_type: 'products',
            entity_id: productId,
            new_data: req.body
        });

        // Get created product
        const [newProduct] = await executeQuery(
            `SELECT * FROM products WHERE id = ?`,
            [productId]
        );

        res.status(201).json({
            success: true,
            message: 'Product created successfully',
            data: {
                ...newProduct,
                uuid: productUuid
            }
        });
    } catch (error) {
        next(error);
    }
};

const updateProduct = async (req, res, next) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({
                success: false,
                errors: errors.array()
            });
        }

        const { id } = req.params;
        const updates = req.body;

        // Check if product exists
        const products = await executeQuery(
            'SELECT * FROM products WHERE uuid = ? AND deleted_at IS NULL',
            [id]
        );

        if (!products.length) {
            return res.status(404).json({
                success: false,
                message: 'Product not found'
            });
        }

        const product = products[0];

        // Check SKU uniqueness if being updated
        if (updates.sku && updates.sku !== product.sku) {
            const existingProducts = await executeQuery(
                'SELECT id FROM products WHERE sku = ? AND id != ? AND deleted_at IS NULL',
                [updates.sku, product.id]
            );

            if (existingProducts.length > 0) {
                return res.status(400).json({
                    success: false,
                    message: 'Product with this SKU already exists'
                });
            }
        }

        // Handle image upload if present
        if (req.file) {
            updates.image = await uploadImage(req.file, 'products');
        }

        // Build update query
        const updateFields = [];
        const updateValues = [];

        Object.keys(updates).forEach(key => {
            if (updates[key] !== undefined && key !== 'id' && key !== 'uuid') {
                updateFields.push(`${key} = ?`);
                updateValues.push(updates[key]);
            }
        });

        updateFields.push('updated_at = NOW()');
        updateValues.push(product.id);

        // Update product
        await executeQuery(
            `UPDATE products SET ${updateFields.join(', ')} WHERE id = ?`,
            updateValues
        );

        // Log activity
        await logActivity({
            user_id: req.user.id,
            action: 'PRODUCT_UPDATED',
            entity_type: 'products',
            entity_id: product.id,
            old_data: product,
            new_data: updates
        });

        // Get updated product
        const [updatedProduct] = await executeQuery(
            `SELECT p.*, 
                    c.name as category_name,
                    s.company_name as supplier_name
             FROM products p
             LEFT JOIN categories c ON p.category_id = c.id
             LEFT JOIN suppliers s ON p.supplier_id = s.id
             WHERE p.id = ?`,
            [product.id]
        );

        res.json({
            success: true,
            message: 'Product updated successfully',
            data: updatedProduct
        });
    } catch (error) {
        next(error);
    }
};

const deleteProduct = async (req, res, next) => {
    try {
        const { id } = req.params;

        // Check if product exists
        const products = await executeQuery(
            'SELECT * FROM products WHERE uuid = ? AND deleted_at IS NULL',
            [id]
        );

        if (!products.length) {
            return res.status(404).json({
                success: false,
                message: 'Product not found'
            });
        }

        const product = products[0];

        // Soft delete product
        await executeQuery(
            'UPDATE products SET deleted_at = NOW() WHERE id = ?',
            [product.id]
        );

        // Log activity
        await logActivity({
            user_id: req.user.id,
            action: 'PRODUCT_DELETED',
            entity_type: 'products',
            entity_id: product.id,
            old_data: product
        });

        res.json({
            success: true,
            message: 'Product deleted successfully'
        });
    } catch (error) {
        next(error);
    }
};

const bulkImportProducts = async (req, res, next) => {
    try {
        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: 'CSV file is required'
            });
        }

        const results = [];
        const errors = [];
        const importedProducts = [];

        // Parse CSV file
        fs.createReadStream(req.file.path)
            .pipe(csv())
            .on('data', (data) => results.push(data))
            .on('end', async () => {
                try {
                    // Process each row
                    for (const row of results) {
                        try {
                            // Validate required fields
                            if (!row.name || !row.sku || !row.cost_price || !row.selling_price) {
                                errors.push({
                                    row,
                                    error: 'Missing required fields'
                                });
                                continue;
                            }

                            // Check if SKU exists
                            const existing = await executeQuery(
                                'SELECT id FROM products WHERE sku = ?',
                                [row.sku]
                            );

                            if (existing.length > 0) {
                                errors.push({
                                    row,
                                    error: 'SKU already exists'
                                });
                                continue;
                            }

                            // Generate barcode
                            const barcode = await generateBarcode(row.sku);

                            // Insert product
                            const productUuid = uuidv4();
                            const result = await executeQuery(
                                `INSERT INTO products (
                                    uuid, name, sku, barcode, category_id, supplier_id,
                                    cost_price, selling_price, quantity, reorder_level,
                                    description, is_active, created_by
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                                [
                                    productUuid,
                                    row.name,
                                    row.sku,
                                    barcode,
                                    row.category_id || null,
                                    row.supplier_id || null,
                                    row.cost_price,
                                    row.selling_price,
                                    row.quantity || 0,
                                    row.reorder_level || 10,
                                    row.description || null,
                                    true,
                                    req.user.id
                                ]
                            );

                            importedProducts.push({
                                uuid: productUuid,
                                name: row.name,
                                sku: row.sku
                            });

                        } catch (error) {
                            errors.push({
                                row,
                                error: error.message
                            });
                        }
                    }

                    // Clean up uploaded file
                    fs.unlinkSync(req.file.path);

                    // Log activity
                    await logActivity({
                        user_id: req.user.id,
                        action: 'PRODUCTS_BULK_IMPORT',
                        entity_type: 'products',
                        new_data: {
                            total: results.length,
                            imported: importedProducts.length,
                            failed: errors.length
                        }
                    });

                    res.json({
                        success: true,
                        message: `Imported ${importedProducts.length} products`,
                        data: {
                            imported: importedProducts.length,
                            failed: errors.length,
                            errors
                        }
                    });

                } catch (error) {
                    next(error);
                }
            });
    } catch (error) {
        next(error);
    }
};

const updateStock = async (req, res, next) => {
    try {
        const { id } = req.params;
        const { quantity, type, notes } = req.body;

        // Check if product exists
        const products = await executeQuery(
            'SELECT * FROM products WHERE uuid = ? AND deleted_at IS NULL',
            [id]
        );

        if (!products.length) {
            return res.status(404).json({
                success: false,
                message: 'Product not found'
            });
        }

        const product = products[0];
        const newQuantity = type === 'add' 
            ? product.quantity + quantity 
            : product.quantity - quantity;

        if (newQuantity < 0) {
            return res.status(400).json({
                success: false,
                message: 'Insufficient stock'
            });
        }

        // Start transaction
        const queries = [
            {
                sql: 'UPDATE products SET quantity = ? WHERE id = ?',
                params: [newQuantity, product.id]
            },
            {
                sql: `INSERT INTO stock_movements (
                    uuid, product_id, type, quantity, previous_quantity,
                    new_quantity, notes, created_by
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                params: [
                    uuidv4(),
                    product.id,
                    type === 'add' ? 'adjustment' : 'adjustment',
                    quantity,
                    product.quantity,
                    newQuantity,
                    notes || 'Stock adjustment',
                    req.user.id
                ]
            }
        ];

        await executeTransaction(queries);

        // Log activity
        await logActivity({
            user_id: req.user.id,
            action: 'STOCK_UPDATED',
            entity_type: 'products',
            entity_id: product.id,
            old_data: { quantity: product.quantity },
            new_data: { quantity: newQuantity }
        });

        // Check low stock and create notification
        if (newQuantity <= product.reorder_level) {
            await executeQuery(
                `INSERT INTO notifications (
                    uuid, user_id, type, title, message, data
                ) VALUES (?, ?, ?, ?, ?, ?)`,
                [
                    uuidv4(),
                    null, // Broadcast to all
                    'low_stock',
                    'Low Stock Alert',
                    `Product ${product.name} has only ${newQuantity} units left`,
                    JSON.stringify({
                        product_id: product.uuid,
                        product_name: product.name,
                        current_stock: newQuantity,
                        reorder_level: product.reorder_level
                    })
                ]
            );
        }

        res.json({
            success: true,
            message: 'Stock updated successfully',
            data: {
                product_id: product.uuid,
                previous_quantity: product.quantity,
                new_quantity: newQuantity
            }
        });
    } catch (error) {
        next(error);
    }
};

module.exports = {
    getProducts,
    getProductById,
    createProduct,
    updateProduct,
    deleteProduct,
    bulkImportProducts,
    updateStock
};