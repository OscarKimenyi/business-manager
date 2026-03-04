const mysql = require('mysql2/promise');
const fs = require('fs').promises;
const path = require('path');

let pool;

async function createConnectionPool() {
    pool = mysql.createPool({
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
    
    return pool;
}

async function getConnection() {
    if (!pool) {
        await createConnectionPool();
    }
    return pool.getConnection();
}

async function executeQuery(sql, params = []) {
    const connection = await getConnection();
    try {
        const [results] = await connection.execute(sql, params);
        return results;
    } finally {
        connection.release();
    }
}

async function executeTransaction(queries) {
    const connection = await getConnection();
    await connection.beginTransaction();
    
    try {
        const results = [];
        for (const { sql, params } of queries) {
            const [result] = await connection.execute(sql, params);
            results.push(result);
        }
        await connection.commit();
        return results;
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

async function createTables(pool) {
    const sqlFilePath = path.join(__dirname, '../../../database/schema.sql');
    const sqlContent = await fs.readFile(sqlFilePath, 'utf8');
    
    // Split SQL content into individual statements
    const statements = sqlContent
        .split(';')
        .filter(statement => statement.trim().length > 0);
    
    const connection = await pool.getConnection();
    try {
        for (let statement of statements) {
            // Skip comment lines
            if (statement.trim().startsWith('--')) continue;
            
            // Execute each statement
            await connection.execute(statement);
        }
        console.log('✅ Database tables created/verified');
    } catch (error) {
        console.error('Error creating tables:', error);
        throw error;
    } finally {
        connection.release();
    }
}

module.exports = {
    getConnection,
    executeQuery,
    executeTransaction,
    createConnectionPool,
    createTables
};