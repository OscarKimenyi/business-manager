const express = require('express');
const router = express.Router();
const { body } = require('express-validator');
const multer = require('multer');
const { authenticate, authorize } = require('../middleware/auth');
const productController = require('../controllers/product.controller');

// Configure multer for file upload
const upload = multer({
    dest: 'uploads/temp/',
    limits: {
        fileSize: parseInt(process.env.MAX_FILE_SIZE) || 5242880
    },
    fileFilter: (req, file, cb) => {
        const allowedTypes = process.env.ALLOWED_FILE_TYPES?.split(',') || ['image/jpeg', 'image/png'];
        if (allowedTypes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error('Invalid file type'), false);
        }
    }
});

// Validation rules
const productValidation = [
    body('name').notEmpty().withMessage('Product name is required'),
    body('sku').notEmpty().withMessage('SKU is required'),
    body('cost_price').isFloat({ min: 0 }).withMessage('Valid cost price is required'),
    body('selling_price').isFloat({ min: 0 }).withMessage('Valid selling price is required'),
    body('category_id').optional().isInt().withMessage('Valid category ID is required'),
    body('supplier_id').optional().isInt().withMessage('Valid supplier ID is required'),
    body('quantity').optional().isInt({ min: 0 }).withMessage('Quantity must be a positive number'),
    body('reorder_level').optional().isInt({ min: 0 }).withMessage('Reorder level must be a positive number')
];

const stockUpdateValidation = [
    body('quantity').isInt({ min: 1 }).withMessage('Quantity must be a positive number'),
    body('type').isIn(['add', 'remove']).withMessage('Type must be add or remove')
];

// Routes
router.get('/', authenticate, productController.getProducts);
router.get('/:id', authenticate, productController.getProductById);
router.post('/', 
    authenticate, 
    authorize('admin', 'manager'),
    upload.single('image'),
    productValidation,
    productController.createProduct
);
router.put('/:id', 
    authenticate, 
    authorize('admin', 'manager'),
    upload.single('image'),
    productValidation,
    productController.updateProduct
);
router.delete('/:id', 
    authenticate, 
    authorize('admin'),
    productController.deleteProduct
);
router.post('/bulk-import',
    authenticate,
    authorize('admin'),
    upload.single('file'),
    productController.bulkImportProducts
);
router.post('/:id/stock',
    authenticate,
    authorize('admin', 'manager'),
    stockUpdateValidation,
    productController.updateStock
);

module.exports = router;