const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const { validationResult } = require('express-validator');
const { executeQuery, executeTransaction } = require('../config/database');
const { AppError } = require('../middleware/errorHandler');
const { sendEmail } = require('../services/email.service');
const { logActivity } = require('../services/activity.service');

const generateTokens = (userId) => {
    const accessToken = jwt.sign(
        { userId },
        process.env.JWT_SECRET,
        { expiresIn: process.env.JWT_EXPIRES_IN }
    );

    const refreshToken = jwt.sign(
        { userId },
        process.env.JWT_REFRESH_SECRET,
        { expiresIn: process.env.JWT_REFRESH_EXPIRES_IN }
    );

    return { accessToken, refreshToken };
};

const register = async (req, res, next) => {
    try {
        // Validate request
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({
                success: false,
                errors: errors.array()
            });
        }

        const { name, email, password, role_id } = req.body;

        // Check if user already exists
        const existingUsers = await executeQuery(
            'SELECT id FROM users WHERE email = ?',
            [email]
        );

        if (existingUsers.length > 0) {
            return res.status(400).json({
                success: false,
                message: 'User already exists with this email'
            });
        }

        // Hash password
        const hashedPassword = await bcrypt.hash(password, 10);

        // Create user
        const userUuid = uuidv4();
        const result = await executeQuery(
            `INSERT INTO users (uuid, name, email, password, role_id, created_by) 
             VALUES (?, ?, ?, ?, ?, ?)`,
            [userUuid, name, email, hashedPassword, role_id || 3, req.user?.id || null]
        );

        // Log activity
        await logActivity({
            user_id: req.user?.id,
            action: 'USER_REGISTERED',
            entity_type: 'users',
            entity_id: result.insertId,
            new_data: { name, email, role_id }
        });

        res.status(201).json({
            success: true,
            message: 'User registered successfully',
            data: {
                uuid: userUuid,
                name,
                email
            }
        });
    } catch (error) {
        next(error);
    }
};

const login = async (req, res, next) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({
                success: false,
                errors: errors.array()
            });
        }

        const { email, password } = req.body;

        // Get user with role
        const users = await executeQuery(
            `SELECT u.*, r.name as role_name 
             FROM users u 
             LEFT JOIN roles r ON u.role_id = r.id 
             WHERE u.email = ? AND u.is_active = 1 AND u.deleted_at IS NULL`,
            [email]
        );

        if (!users.length) {
            return res.status(401).json({
                success: false,
                message: 'Invalid credentials'
            });
        }

        const user = users[0];

        // Check password
        const isPasswordValid = await bcrypt.compare(password, user.password);
        if (!isPasswordValid) {
            return res.status(401).json({
                success: false,
                message: 'Invalid credentials'
            });
        }

        // Generate tokens
        const { accessToken, refreshToken } = generateTokens(user.id);

        // Save refresh token
        const refreshTokenExpiry = new Date();
        refreshTokenExpiry.setDate(refreshTokenExpiry.getDate() + 7); // 7 days

        await executeQuery(
            `INSERT INTO refresh_tokens (user_id, token, expires_at) 
             VALUES (?, ?, ?)`,
            [user.id, refreshToken, refreshTokenExpiry]
        );

        // Update last login
        await executeQuery(
            'UPDATE users SET last_login = NOW() WHERE id = ?',
            [user.id]
        );

        // Log activity
        await logActivity({
            user_id: user.id,
            action: 'USER_LOGIN',
            ip_address: req.ip,
            user_agent: req.get('User-Agent')
        });

        res.json({
            success: true,
            message: 'Login successful',
            data: {
                user: {
                    id: user.uuid,
                    name: user.name,
                    email: user.email,
                    role: user.role_name,
                    avatar: user.avatar
                },
                tokens: {
                    access: accessToken,
                    refresh: refreshToken
                }
            }
        });
    } catch (error) {
        next(error);
    }
};

const refreshToken = async (req, res, next) => {
    try {
        const { refreshToken } = req.body;

        if (!refreshToken) {
            return res.status(400).json({
                success: false,
                message: 'Refresh token is required'
            });
        }

        // Verify refresh token
        const decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET);

        // Check if token exists in database
        const tokens = await executeQuery(
            'SELECT * FROM refresh_tokens WHERE token = ? AND expires_at > NOW()',
            [refreshToken]
        );

        if (!tokens.length) {
            return res.status(401).json({
                success: false,
                message: 'Invalid or expired refresh token'
            });
        }

        // Generate new tokens
        const { accessToken, refreshToken: newRefreshToken } = generateTokens(decoded.userId);

        // Delete old refresh token
        await executeQuery(
            'DELETE FROM refresh_tokens WHERE token = ?',
            [refreshToken]
        );

        // Save new refresh token
        const refreshTokenExpiry = new Date();
        refreshTokenExpiry.setDate(refreshTokenExpiry.getDate() + 7);

        await executeQuery(
            'INSERT INTO refresh_tokens (user_id, token, expires_at) VALUES (?, ?, ?)',
            [decoded.userId, newRefreshToken, refreshTokenExpiry]
        );

        res.json({
            success: true,
            data: {
                access: accessToken,
                refresh: newRefreshToken
            }
        });
    } catch (error) {
        if (error.name === 'TokenExpiredError') {
            return res.status(401).json({
                success: false,
                message: 'Refresh token expired'
            });
        }
        next(error);
    }
};

const logout = async (req, res, next) => {
    try {
        const { refreshToken } = req.body;

        if (refreshToken) {
            // Delete refresh token from database
            await executeQuery(
                'DELETE FROM refresh_tokens WHERE token = ?',
                [refreshToken]
            );
        }

        // Log activity
        await logActivity({
            user_id: req.user?.id,
            action: 'USER_LOGOUT',
            ip_address: req.ip,
            user_agent: req.get('User-Agent')
        });

        res.json({
            success: true,
            message: 'Logged out successfully'
        });
    } catch (error) {
        next(error);
    }
};

const forgotPassword = async (req, res, next) => {
    try {
        const { email } = req.body;

        // Find user
        const users = await executeQuery(
            'SELECT * FROM users WHERE email = ?',
            [email]
        );

        if (!users.length) {
            // Don't reveal if user exists or not
            return res.json({
                success: true,
                message: 'If your email exists in our system, you will receive a password reset link'
            });
        }

        const user = users[0];

        // Generate reset token
        const resetToken = jwt.sign(
            { userId: user.id },
            process.env.JWT_SECRET,
            { expiresIn: '1h' }
        );

        // Save reset token to user (you might want a separate table for this)
        await executeQuery(
            'UPDATE users SET reset_token = ? WHERE id = ?',
            [resetToken, user.id]
        );

        // Send email
        const resetUrl = `${process.env.FRONTEND_URL}/reset-password?token=${resetToken}`;
        
        await sendEmail({
            to: user.email,
            subject: 'Password Reset Request',
            template: 'forgot-password',
            context: {
                name: user.name,
                resetUrl
            }
        });

        res.json({
            success: true,
            message: 'Password reset email sent'
        });
    } catch (error) {
        next(error);
    }
};

const resetPassword = async (req, res, next) => {
    try {
        const { token, newPassword } = req.body;

        // Verify token
        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        // Find user
        const users = await executeQuery(
            'SELECT * FROM users WHERE id = ? AND reset_token = ?',
            [decoded.userId, token]
        );

        if (!users.length) {
            return res.status(400).json({
                success: false,
                message: 'Invalid or expired reset token'
            });
        }

        // Hash new password
        const hashedPassword = await bcrypt.hash(newPassword, 10);

        // Update password and clear reset token
        await executeQuery(
            'UPDATE users SET password = ?, reset_token = NULL WHERE id = ?',
            [hashedPassword, decoded.userId]
        );

        // Log activity
        await logActivity({
            user_id: decoded.userId,
            action: 'PASSWORD_RESET',
            ip_address: req.ip
        });

        res.json({
            success: true,
            message: 'Password reset successfully'
        });
    } catch (error) {
        if (error.name === 'TokenExpiredError') {
            return res.status(400).json({
                success: false,
                message: 'Reset token expired'
            });
        }
        next(error);
    }
};

const changePassword = async (req, res, next) => {
    try {
        const { currentPassword, newPassword } = req.body;

        // Get user with password
        const users = await executeQuery(
            'SELECT * FROM users WHERE id = ?',
            [req.user.id]
        );

        const user = users[0];

        // Verify current password
        const isPasswordValid = await bcrypt.compare(currentPassword, user.password);
        if (!isPasswordValid) {
            return res.status(401).json({
                success: false,
                message: 'Current password is incorrect'
            });
        }

        // Hash new password
        const hashedPassword = await bcrypt.hash(newPassword, 10);

        // Update password
        await executeQuery(
            'UPDATE users SET password = ? WHERE id = ?',
            [hashedPassword, req.user.id]
        );

        // Log activity
        await logActivity({
            user_id: req.user.id,
            action: 'PASSWORD_CHANGED',
            ip_address: req.ip
        });

        res.json({
            success: true,
            message: 'Password changed successfully'
        });
    } catch (error) {
        next(error);
    }
};

const getProfile = async (req, res, next) => {
    try {
        const users = await executeQuery(
            `SELECT u.uuid, u.name, u.email, u.avatar, u.created_at, r.name as role_name
             FROM users u
             LEFT JOIN roles r ON u.role_id = r.id
             WHERE u.id = ?`,
            [req.user.id]
        );

        res.json({
            success: true,
            data: users[0]
        });
    } catch (error) {
        next(error);
    }
};

const updateProfile = async (req, res, next) => {
    try {
        const { name, email, avatar } = req.body;

        // Check if email is already taken by another user
        if (email !== req.user.email) {
            const existingUsers = await executeQuery(
                'SELECT id FROM users WHERE email = ? AND id != ?',
                [email, req.user.id]
            );

            if (existingUsers.length > 0) {
                return res.status(400).json({
                    success: false,
                    message: 'Email already taken'
                });
            }
        }

        // Get old data for logging
        const oldData = await executeQuery(
            'SELECT name, email, avatar FROM users WHERE id = ?',
            [req.user.id]
        );

        // Update user
        await executeQuery(
            'UPDATE users SET name = ?, email = ?, avatar = ? WHERE id = ?',
            [name, email, avatar, req.user.id]
        );

        // Log activity
        await logActivity({
            user_id: req.user.id,
            action: 'PROFILE_UPDATED',
            entity_type: 'users',
            entity_id: req.user.id,
            old_data: oldData[0],
            new_data: { name, email, avatar }
        });

        res.json({
            success: true,
            message: 'Profile updated successfully'
        });
    } catch (error) {
        next(error);
    }
};

module.exports = {
    register,
    login,
    refreshToken,
    logout,
    forgotPassword,
    resetPassword,
    changePassword,
    getProfile,
    updateProfile
};