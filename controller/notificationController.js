/**
 * ============================================================================
 * NOTIFICATION CONTROLLER & FCM ENGINE
 * PURDCS Mobile Banking (Puri Service Urban & Rural Development Co-operative Society)
 * ============================================================================
 * Database: Oracle DB (PURI_CBS_VIEW schema, DB_ID: 5)
 * Tables:
 *   - TD_NOTIFICATION (Preserves SL_NO, NARRATION, SEND_USER_ID, VIEW_FLAG, CREATED_BY, CREATED_DT)
 *   - TD_NOTIFICATION_USER (Broadcast user-level read/dismiss tracking)
 *   - TD_USER_DEVICE_TOKEN (FCM device push tokens for iOS & Android)
 *   - TD_NOTIFICATION_TEMPLATE (13 Configured Event Templates)
 *   - TD_NOTIFICATION_BATCH_LOG (Scheduler Execution History)
 * ============================================================================
 */

const db_details = require("../db/conString");
const oracledb = require("oracledb");
const dateFormat = require("dateformat");
const path = require("path");
const fs = require("fs");

// Initialize Firebase Admin SDK (Modular SDK v12/v13+)
let admin = null;
let messaging = null;

function loadFirebaseServiceAccount() {
    if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
        try {
            return JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY);
        } catch (e) {
            console.warn('[FCM] Error parsing FIREBASE_SERVICE_ACCOUNT_KEY env:', e.message);
        }
    }

    const candidatePaths = [
        process.env.GOOGLE_APPLICATION_CREDENTIALS,
        path.join(__dirname, '../serviceAccountKey.json'),
        path.join(__dirname, '../config/serviceAccountKey.json'),
        path.join(__dirname, '../firebase-service-account.json'),
        path.join(process.cwd(), 'serviceAccountKey.json')
    ];

    // Auto-detect any *firebase-adminsdk*.json in backend root
    try {
        const rootDir = path.join(__dirname, '..');
        const files = fs.readdirSync(rootDir);
        for (const file of files) {
            if (file.endsWith('.json') && (file.includes('firebase') || file.includes('serviceAccount') || file.includes('purdcs'))) {
                candidatePaths.push(path.join(rootDir, file));
            }
        }
    } catch (e) {}

    for (const keyPath of candidatePaths) {
        if (keyPath && fs.existsSync(keyPath)) {
            try {
                const parsed = JSON.parse(fs.readFileSync(keyPath, 'utf8'));
                if (parsed.private_key && parsed.client_email) {
                    console.log(`[FCM] Loaded Firebase Service Account: ${keyPath}`);
                    return parsed;
                }
            } catch (err) {
                // Not a valid service account JSON, skip
            }
        }
    }
    return null;
}

try {
    admin = require('firebase-admin');
    const { cert, initializeApp, getApps, getApp } = require('firebase-admin/app');
    const { getMessaging } = require('firebase-admin/messaging');

    const activeApps = getApps();
    if (!activeApps.length) {
        const serviceAccount = loadFirebaseServiceAccount();
        const initOptions = { projectId: 'purdcs-68274' };

        if (serviceAccount) {
            initOptions.credential = cert(serviceAccount);
        } else {
            console.warn('[FCM] Notice: No serviceAccountKey.json detected in backend directory yet. FCM push dispatch will require serviceAccountKey.json to authenticate with Google Cloud.');
        }

        const app = initializeApp(initOptions);
        messaging = getMessaging(app);
        console.log('[FCM] Firebase Admin SDK initialized successfully with Service Account! (Project: ' + (initOptions.projectId || 'purdcs-68274') + ')');
    } else {
        messaging = getMessaging(getApp());
        console.log('[FCM] Reusing existing Firebase Admin App.');
    }
} catch (e) {
    console.warn('[FCM] Firebase admin initialization error:', e.message);
}

const DB_ID = 5; // PURDCS Oracle Schema
const pools = {};

const getPool = async (pax_id = DB_ID) => {
    if (!pools[pax_id]) {
        if (!db_details[pax_id]) {
            throw new Error(`Database configuration for ID ${pax_id} not found.`);
        }
        pools[pax_id] = await oracledb.createPool(db_details[pax_id]);
    }
    return pools[pax_id];
};

const getConnection = async (pax_id = DB_ID) => {
    const pool = await getPool(pax_id);
    return await pool.getConnection();
};

/**
 * Execute arbitrary SQL with parameter binding and auto-commit
 */
async function executeSql(sql, binds = [], autoCommit = true) {
    let con;
    try {
        con = await getConnection(DB_ID);
        const result = await con.execute(sql, binds, {
            autoCommit,
            outFormat: oracledb.OUT_FORMAT_OBJECT
        });
        return { suc: 1, result };
    } catch (err) {
        console.error('[NotificationController] SQL Error:', err.message, '\nQuery:', sql);
        return { suc: 0, msg: err.message };
    } finally {
        if (con) {
            try { await con.close(); } catch (e) {}
        }
    }
}

/**
 * Send FCM Push Notification to single or multiple device tokens
 * Handles both iOS (APNs) and Android notification channel
 */
async function sendFcmPush({ tokens, title, body, data = {}, priority = 'high' }) {
    if (!tokens || tokens.length === 0) {
        return { success: false, reason: 'No device tokens provided' };
    }

    if (!messaging) {
        try {
            const { getMessaging } = require('firebase-admin/messaging');
            if (admin && admin.getApps().length > 0) {
                messaging = getMessaging(admin.getApp());
            }
        } catch (e) {
            console.warn('[FCM] Error resolving messaging instance:', e.message);
        }
    }

    if (!messaging) {
        console.warn('[FCM] Push skipped: Firebase Messaging is not initialized. Please ensure serviceAccountKey.json is placed in the backend folder.');
        return { success: false, reason: 'Firebase Messaging not initialized' };
    }

    const payloadData = {};
    for (const [key, val] of Object.entries(data)) {
        payloadData[key] = typeof val === 'string' ? val : JSON.stringify(val);
    }

    const message = {
        notification: {
            title: title || 'PURDCS Alert',
            body: body || ''
        },
        data: payloadData,
        android: {
            priority: priority === 'urgent' || priority === 'high' ? 'high' : 'normal',
            notification: {
                channelId: 'purdcs_alerts',
                sound: 'default',
                color: '#0D2137',
                clickAction: 'FLUTTER_NOTIFICATION_CLICK'
            }
        },
        apns: {
            payload: {
                aps: {
                    alert: {
                        title: title || 'PURDCS Alert',
                        body: body || ''
                    },
                    sound: 'default',
                    badge: 1,
                    contentAvailable: true
                }
            },
            headers: {
                'apns-priority': priority === 'urgent' || priority === 'high' ? '10' : '5'
            }
        }
    };

    try {
        if (tokens.length === 1) {
            const response = await messaging.send({
                ...message,
                token: tokens[0]
            });
            console.log(`[FCM] Push sent successfully. MessageId: ${response}`);
            return { success: true, count: 1, response };
        } else {
            const response = await messaging.sendEachForMulticast({
                ...message,
                tokens: tokens.slice(0, 500)
            });
            console.log(`[FCM] Multicast push sent: ${response.successCount} succeeded, ${response.failureCount} failed.`);
            return {
                success: true,
                count: response.successCount,
                failureCount: response.failureCount,
                responses: response.responses
            };
        }
    } catch (err) {
        if (err.message && err.message.includes('Could not load the default credentials')) {
            console.error('[FCM] Authentication Error: Firebase Admin SDK requires a Google Service Account Private Key to send push notifications.');
            console.error('[FCM] Please place your Firebase serviceAccountKey.json in /Users/ssspl-mac/subham/projects/node_projects/purdcs_app_api/serviceAccountKey.json');
        } else {
            console.error('[FCM] Error dispatching push:', err.message);
        }
        return { success: false, error: err.message };
    }
}

/**
 * 1. Register or update FCM device token
 */
async function registerDeviceToken({ cust_id, phone_no, fcm_token, platform, device_model, os_version, app_version }) {
    if (!fcm_token) return { suc: 0, msg: 'FCM Token required' };

    const cleanCust = cust_id && cust_id !== 'null' ? cust_id : 'GUEST';
    const cleanPhone = phone_no && phone_no !== 'null' ? (phone_no.length > 10 ? phone_no.slice(-10) : phone_no) : '';
    const cleanPlatform = (platform || 'UNKNOWN').toUpperCase();

    // Check if token already exists
    const checkSql = `SELECT TOKEN_ID FROM "PURI_CBS_VIEW"."TD_USER_DEVICE_TOKEN" WHERE FCM_TOKEN = :0`;
    const checkRes = await executeSql(checkSql, [fcm_token]);

    if (checkRes.suc && checkRes.result.rows && checkRes.result.rows.length > 0) {
        const updateSql = `
            UPDATE "PURI_CBS_VIEW"."TD_USER_DEVICE_TOKEN"
            SET CUST_ID = :0, PHONE_NO = :1, PLATFORM = :2, DEVICE_MODEL = :3, OS_VERSION = :4,
                APP_VERSION = :5, IS_ACTIVE = 'Y', LAST_SEEN_DT = SYSTIMESTAMP
            WHERE FCM_TOKEN = :6
        `;
        return await executeSql(updateSql, [cleanCust, cleanPhone, cleanPlatform, device_model || '', os_version || '', app_version || '1.0.0', fcm_token]);
    } else {
        const insertSql = `
            INSERT INTO "PURI_CBS_VIEW"."TD_USER_DEVICE_TOKEN" (
                TOKEN_ID, CUST_ID, PHONE_NO, FCM_TOKEN, PLATFORM,
                DEVICE_MODEL, OS_VERSION, APP_VERSION, IS_ACTIVE, LAST_SEEN_DT, CREATED_DT
            ) VALUES (
                NVL((SELECT MAX(TOKEN_ID) FROM "PURI_CBS_VIEW"."TD_USER_DEVICE_TOKEN"), 10000) + 1,
                :0, :1, :2, :3, :4, :5, :6, 'Y', SYSTIMESTAMP, SYSTIMESTAMP
            )
        `;
        return await executeSql(insertSql, [cleanCust, cleanPhone, fcm_token, cleanPlatform, device_model || '', os_version || '', app_version || '1.0.0']);
    }
}

/**
 * 2. Unregister device token on logout
 */
async function unregisterDeviceToken(fcm_token) {
    if (!fcm_token) return { suc: 0, msg: 'FCM Token required' };
    const sql = `UPDATE "PURI_CBS_VIEW"."TD_USER_DEVICE_TOKEN" SET IS_ACTIVE = 'N', LAST_SEEN_DT = SYSTIMESTAMP WHERE FCM_TOKEN = :0`;
    return await executeSql(sql, [fcm_token]);
}

/**
 * 3. Fetch notifications for mobile app with category and unread filtering
 */
async function getUserNotifications({ cust_id, phone_no, category, unread_only }) {
    const cleanCust = cust_id && cust_id !== 'null' ? cust_id : '';
    const cleanPhone = phone_no && phone_no !== 'null' ? (phone_no.length > 10 ? phone_no.slice(-10) : phone_no) : '';

    let sql = `
        SELECT 
            n.SL_NO,
            n.SL_NO AS NOTIFICATION_ID,
            n.NARRATION,
            n.NARRATION AS MESSAGE,
            n.SEND_USER_ID,
            NVL(n.TITLE, 'PURDCS Alert') AS TITLE,
            NVL(n.TYPE_CODE, 'GENERAL') AS TYPE_CODE,
            NVL(n.CATEGORY, 'GENERAL') AS CATEGORY,
            NVL(n.IS_AUTO, 'N') AS IS_AUTO,
            NVL(n.PRIORITY, 'NORMAL') AS PRIORITY,
            n.TARGET_ACCOUNT_NO,
            n.ACTION_ROUTE,
            n.METADATA_JSON,
            TO_CHAR(n.CREATED_DT, 'YYYY-MM-DD HH24:MI:SS') AS CREATED_DT,
            CASE 
                WHEN n.SEND_USER_ID = 'all' THEN NVL(u.IS_READ, 'N')
                ELSE NVL(n.VIEW_FLAG, 'N')
            END AS IS_READ,
            CASE 
                WHEN n.SEND_USER_ID = 'all' THEN NVL(u.IS_READ, 'N')
                ELSE NVL(n.VIEW_FLAG, 'N')
            END AS VIEW_FLAG
        FROM "PURI_CBS_VIEW"."TD_NOTIFICATION" n
        LEFT JOIN "PURI_CBS_VIEW"."TD_NOTIFICATION_USER" u
            ON n.SL_NO = u.NOTIFICATION_SL_NO
            AND (u.CUST_ID = '${cleanCust}' OR (u.PHONE_NO = '${cleanPhone}' AND '${cleanPhone}' IS NOT NULL))
        WHERE (n.STATUS IS NULL OR n.STATUS = 'ACTIVE')
          AND (
              n.SEND_USER_ID = 'all'
              OR n.SEND_USER_ID = '${cleanCust}'
              OR n.SEND_USER_ID = '${cleanPhone}'
              OR n.TARGET_AUDIENCE = 'ALL'
              OR (n.TARGET_AUDIENCE = 'INDIVIDUAL' AND n.SEND_USER_ID = '${cleanCust}')
          )
          AND NVL(u.IS_DELETED, 'N') = 'N'
    `;

    if (category && category !== 'ALL') {
        sql += ` AND UPPER(n.CATEGORY) = '${category.toUpperCase()}'`;
    }

    if (unread_only) {
        sql += ` AND (
            (n.SEND_USER_ID = 'all' AND NVL(u.IS_READ, 'N') = 'N')
            OR (n.SEND_USER_ID != 'all' AND NVL(n.VIEW_FLAG, 'N') = 'N')
        )`;
    }

    sql += ` ORDER BY n.SL_NO DESC`;

    const res = await executeSql(sql);
    const notifications = res.suc && res.result.rows ? res.result.rows : [];

    // Calculate unread count
    const unreadCount = notifications.filter(n => n.IS_READ === 'N' || n.VIEW_FLAG === 'N').length;

    return {
        suc: 1,
        unread_count: unreadCount,
        total_count: notifications.length,
        notifications
    };
}

/**
 * 4. Get unread count for bell badge
 */
async function getUnreadCount({ cust_id, phone_no }) {
    const listRes = await getUserNotifications({ cust_id, phone_no, unread_only: true });
    return {
        suc: 1,
        unread_count: listRes.unread_count || 0
    };
}

/**
 * 5. Mark single notification as read
 */
async function markNotificationAsRead({ notification_id, cust_id, phone_no }) {
    if (!notification_id) return { suc: 0, msg: 'notification_id required' };

    const cleanCust = cust_id || '';
    const cleanPhone = phone_no ? (phone_no.length > 10 ? phone_no.slice(-10) : phone_no) : '';

    // Direct update on TD_NOTIFICATION
    const updateMaster = `UPDATE "PURI_CBS_VIEW"."TD_NOTIFICATION" SET VIEW_FLAG = 'Y' WHERE SL_NO = :0`;
    await executeSql(updateMaster, [notification_id]);

    // For broadcast 'all' messages, record user read in TD_NOTIFICATION_USER
    if (cleanCust || cleanPhone) {
        const checkSql = `SELECT ID FROM "PURI_CBS_VIEW"."TD_NOTIFICATION_USER" WHERE NOTIFICATION_SL_NO = :0 AND (CUST_ID = :1 OR PHONE_NO = :2)`;
        const checkRes = await executeSql(checkSql, [notification_id, cleanCust, cleanPhone]);

        if (checkRes.suc && checkRes.result.rows && checkRes.result.rows.length > 0) {
            const upd = `UPDATE "PURI_CBS_VIEW"."TD_NOTIFICATION_USER" SET IS_READ = 'Y', READ_DT = SYSTIMESTAMP WHERE ID = :0`;
            await executeSql(upd, [checkRes.result.rows[0].ID]);
        } else {
            const ins = `
                INSERT INTO "PURI_CBS_VIEW"."TD_NOTIFICATION_USER" (
                    ID, NOTIFICATION_SL_NO, CUST_ID, PHONE_NO, IS_READ, READ_DT, IS_DELETED, DELIVERED_DT
                ) VALUES (
                    NVL((SELECT MAX(ID) FROM "PURI_CBS_VIEW"."TD_NOTIFICATION_USER"), 5000000) + 1,
                    :0, :1, :2, 'Y', SYSTIMESTAMP, 'N', SYSTIMESTAMP
                )
            `;
            await executeSql(ins, [notification_id, cleanCust, cleanPhone]);
        }
    }

    return { suc: 1, msg: 'Marked as read' };
}

/**
 * 6. Mark all notifications as read for current user
 */
async function markAllNotificationsAsRead({ cust_id, phone_no }) {
    const cleanCust = cust_id || '';
    const cleanPhone = phone_no ? (phone_no.length > 10 ? phone_no.slice(-10) : phone_no) : '';

    if (cleanCust || cleanPhone) {
        const sql = `
            UPDATE "PURI_CBS_VIEW"."TD_NOTIFICATION" 
            SET VIEW_FLAG = 'Y' 
            WHERE (SEND_USER_ID = '${cleanCust}' OR SEND_USER_ID = '${cleanPhone}')
        `;
        await executeSql(sql);

        // Also record broadcast 'all' as read
        const insertMissing = `
            INSERT INTO "PURI_CBS_VIEW"."TD_NOTIFICATION_USER" (
                ID, NOTIFICATION_SL_NO, CUST_ID, PHONE_NO, IS_READ, READ_DT, IS_DELETED, DELIVERED_DT
            )
            SELECT 
                NVL((SELECT MAX(ID) FROM "PURI_CBS_VIEW"."TD_NOTIFICATION_USER"), 5000000) + ROWNUM,
                n.SL_NO,
                '${cleanCust}',
                '${cleanPhone}',
                'Y',
                SYSTIMESTAMP,
                'N',
                SYSTIMESTAMP
            FROM "PURI_CBS_VIEW"."TD_NOTIFICATION" n
            WHERE n.SEND_USER_ID = 'all'
              AND NOT EXISTS (
                  SELECT 1 FROM "PURI_CBS_VIEW"."TD_NOTIFICATION_USER" u
                  WHERE u.NOTIFICATION_SL_NO = n.SL_NO
                    AND (u.CUST_ID = '${cleanCust}' OR u.PHONE_NO = '${cleanPhone}')
              )
        `;
        await executeSql(insertMissing);
    }
    return { suc: 1, msg: 'All marked as read' };
}

/**
 * 7. Delete / dismiss notification for user
 */
async function deleteNotification({ notification_id, cust_id, phone_no }) {
    if (!notification_id) return { suc: 0, msg: 'notification_id required' };

    const cleanCust = cust_id || '';
    const cleanPhone = phone_no || '';

    if (cleanCust || cleanPhone) {
        const ins = `
            INSERT INTO "PURI_CBS_VIEW"."TD_NOTIFICATION_USER" (
                ID, NOTIFICATION_SL_NO, CUST_ID, PHONE_NO, IS_READ, READ_DT, IS_DELETED, DELIVERED_DT
            ) VALUES (
                NVL((SELECT MAX(ID) FROM "PURI_CBS_VIEW"."TD_NOTIFICATION_USER"), 5000000) + 1,
                :0, :1, :2, 'Y', SYSTIMESTAMP, 'Y', SYSTIMESTAMP
            )
        `;
        await executeSql(ins, [notification_id, cleanCust, cleanPhone]);
    }
    return { suc: 1, msg: 'Notification dismissed' };
}

/**
 * 8. Dispatch manual notification from Admin
 */
async function sendManualNotification(payload, io) {
    const {
        type_code = 'GENERAL',
        category = 'GENERAL',
        title,
        message,
        target_audience = 'ALL',
        target_branch_code,
        target_cust_id,
        target_account_no,
        action_route,
        priority = 'NORMAL',
        send_push = true,
        created_by = 'ADMIN',
        metadata = {}
    } = payload;

    if (!title || !message) {
        return { suc: 0, msg: 'Title and message are required' };
    }

    const sendUserId = (target_audience === 'ALL') ? 'all' : (target_cust_id || 'all');

    // Insert into TD_NOTIFICATION (maintaining SL_NO, NARRATION, SEND_USER_ID, VIEW_FLAG, CREATED_BY, CREATED_DT)
    const insertSql = `
        INSERT INTO "PURI_CBS_VIEW"."TD_NOTIFICATION" (
            SL_NO, NARRATION, SEND_USER_ID, VIEW_FLAG, CREATED_BY, CREATED_DT,
            TITLE, TYPE_CODE, CATEGORY, IS_AUTO, TARGET_AUDIENCE, TARGET_BRANCH_CODE,
            TARGET_ACCOUNT_NO, ACTION_ROUTE, PRIORITY, SEND_PUSH, PUSH_STATUS,
            METADATA_JSON, STATUS
        ) VALUES (
            NVL((SELECT MAX(SL_NO) FROM "PURI_CBS_VIEW"."TD_NOTIFICATION"), 0) + 1,
            :0, :1, 'N', :2, SYSDATE,
            :3, :4, :5, 'N', :6, :7,
            :8, :9, :10, :11, 'PENDING',
            :12, 'ACTIVE'
        )
    `;

    const binds = [
        message.slice(0, 1500),
        sendUserId,
        created_by,
        title.slice(0, 200),
        type_code,
        category.toUpperCase(),
        target_audience.toUpperCase(),
        target_branch_code || null,
        target_account_no || null,
        action_route || null,
        priority.toUpperCase(),
        send_push ? 'Y' : 'N',
        JSON.stringify(metadata)
    ];

    const insertRes = await executeSql(insertSql, binds);
    if (!insertRes.suc) {
        return { suc: 0, msg: 'Failed to insert notification: ' + insertRes.msg };
    }

    // Lookup active FCM tokens for target audience
    let pushTokens = [];
    if (send_push) {
        let tokenSql = `SELECT FCM_TOKEN FROM "PURI_CBS_VIEW"."TD_USER_DEVICE_TOKEN" WHERE IS_ACTIVE = 'Y'`;
        const tokenBinds = [];

        if (target_audience === 'INDIVIDUAL' && target_cust_id) {
            tokenSql += ` AND (CUST_ID = :0 OR PHONE_NO = :1)`;
            tokenBinds.push(target_cust_id, target_cust_id.slice(-10));
        } else if (target_audience === 'BRANCH' && target_branch_code) {
            tokenSql += ` AND CUST_ID IN (SELECT CUST_ID FROM "PURI_CBS_VIEW"."MM_CUSTOMER" WHERE BRANCH_CODE = :0)`;
            tokenBinds.push(target_branch_code);
        }

        const tokenRes = await executeSql(tokenSql, tokenBinds);
        if (tokenRes.suc && tokenRes.result.rows) {
            pushTokens = tokenRes.result.rows.map(r => r.FCM_TOKEN).filter(Boolean);
        }
    }

    // Dispatch FCM Push Notifications
    let pushSummary = { sent: 0, failed: 0 };
    if (send_push && pushTokens.length > 0) {
        const pushResult = await sendFcmPush({
            tokens: pushTokens,
            title,
            body: message,
            priority,
            data: {
                type_code,
                category,
                route: action_route || ''
            }
        });
        pushSummary.sent = pushResult.count || 0;
        pushSummary.failed = pushResult.failureCount || 0;
    }

    // Broadcast Socket update to active mobile clients
    if (io) {
        try {
            io.emit('notification_bell_update', { title, type_code, target_audience });
        } catch (e) {}
    }

    return {
        suc: 1,
        msg: 'Notification sent successfully',
        push_tokens_targeted: pushTokens.length,
        push_summary: pushSummary
    };
}

/**
 * 9. Notification History for Admin
 */
async function getNotificationHistory({ type_code, category, audience, search, limit = 100 }) {
    let sql = `
        SELECT 
            n.SL_NO,
            NVL(n.TITLE, 'PURDCS Alert') AS TITLE,
            n.NARRATION,
            n.SEND_USER_ID,
            NVL(n.TYPE_CODE, 'GENERAL') AS TYPE_CODE,
            NVL(n.CATEGORY, 'GENERAL') AS CATEGORY,
            NVL(n.IS_AUTO, 'N') AS IS_AUTO,
            NVL(n.TARGET_AUDIENCE, 'INDIVIDUAL') AS TARGET_AUDIENCE,
            NVL(n.PRIORITY, 'NORMAL') AS PRIORITY,
            NVL(n.PUSH_STATUS, 'SENT') AS PUSH_STATUS,
            n.CREATED_BY,
            TO_CHAR(n.CREATED_DT, 'YYYY-MM-DD HH24:MI:SS') AS CREATED_DT
        FROM "PURI_CBS_VIEW"."TD_NOTIFICATION" n
        WHERE (n.STATUS IS NULL OR n.STATUS = 'ACTIVE')
    `;

    if (type_code && type_code !== 'ALL') {
        sql += ` AND n.TYPE_CODE = '${type_code}'`;
    }
    if (category && category !== 'ALL') {
        sql += ` AND n.CATEGORY = '${category.toUpperCase()}'`;
    }
    if (audience && audience !== 'ALL') {
        sql += ` AND n.TARGET_AUDIENCE = '${audience.toUpperCase()}'`;
    }
    if (search) {
        sql += ` AND (LOWER(n.TITLE) LIKE '%${search.toLowerCase()}%' OR LOWER(n.NARRATION) LIKE '%${search.toLowerCase()}%')`;
    }

    sql += ` ORDER BY n.SL_NO DESC`;

    const res = await executeSql(sql);
    return {
        suc: 1,
        history: res.suc && res.result.rows ? res.result.rows : []
    };
}

/**
 * 10. Admin Stats Overview
 */
async function getNotificationStats() {
    const notifStatsSql = `
        SELECT 
            COUNT(1) AS TOTAL_NOTIFICATIONS,
            SUM(CASE WHEN IS_AUTO = 'Y' THEN 1 ELSE 0 END) AS AUTO_COUNT,
            SUM(CASE WHEN IS_AUTO = 'N' OR IS_AUTO IS NULL THEN 1 ELSE 0 END) AS MANUAL_COUNT,
            SUM(CASE WHEN PUSH_STATUS = 'SENT' THEN 1 ELSE 0 END) AS PUSH_SENT_COUNT
        FROM "PURI_CBS_VIEW"."TD_NOTIFICATION"
    `;

    const deviceStatsSql = `
        SELECT 
            COUNT(1) AS TOTAL_DEVICES,
            SUM(CASE WHEN PLATFORM = 'ANDROID' AND IS_ACTIVE = 'Y' THEN 1 ELSE 0 END) AS ANDROID_COUNT,
            SUM(CASE WHEN PLATFORM = 'IOS' AND IS_ACTIVE = 'Y' THEN 1 ELSE 0 END) AS IOS_COUNT,
            SUM(CASE WHEN IS_ACTIVE = 'Y' THEN 1 ELSE 0 END) AS ACTIVE_DEVICES
        FROM "PURI_CBS_VIEW"."TD_USER_DEVICE_TOKEN"
    `;

    const [notifRes, deviceRes] = await Promise.all([
        executeSql(notifStatsSql),
        executeSql(deviceStatsSql)
    ]);

    return {
        suc: 1,
        stats: {
            monthly: notifRes.suc && notifRes.result.rows ? notifRes.result.rows[0] : {},
            devices: deviceRes.suc && deviceRes.result.rows ? deviceRes.result.rows[0] : {}
        }
    };
}

/**
 * 11. Master Templates
 */
async function getNotificationTemplates() {
    const sql = `
        SELECT 
            TEMPLATE_ID, TYPE_CODE, TYPE_NAME, CATEGORY, IS_AUTO,
            DEFAULT_TITLE, TEMPLATE_BODY, DEFAULT_PRIORITY, DEFAULT_ROUTE, ICON_KEY
        FROM "PURI_CBS_VIEW"."TD_NOTIFICATION_TEMPLATE"
        ORDER BY TEMPLATE_ID ASC
    `;
    const res = await executeSql(sql);
    return {
        suc: 1,
        templates: res.suc && res.result.rows ? res.result.rows : []
    };
}

/**
 * 12. Automated CBS Trigger Scan Queries & Runner (7 Auto Types)
 */
const AUTO_JOBS = {
    EMI_DUE: {
        name: 'JOB_EMI_DUE',
        type_code: 'EMI_DUE',
        category: 'LOAN',
        priority: 'HIGH',
        route: '/loan_details',
        query: `
            SELECT 
                l.LOAN_ID AS ACCOUNT_NO,
                l.CUST_ID,
                c.CUST_NAME,
                c.PHONE_NO,
                l.EMI_AMOUNT AS AMOUNT,
                TO_CHAR(l.NEXT_DUE_DT, 'DD-Mon-YYYY') AS DUE_DATE
            FROM "PURI_CBS_VIEW"."TD_LOAN" l
            JOIN "PURI_CBS_VIEW"."MM_CUSTOMER" c ON l.CUST_ID = c.CUST_ID
            WHERE l.STATUS = 'ACTIVE'
              AND l.NEXT_DUE_DT BETWEEN TRUNC(SYSDATE) AND TRUNC(SYSDATE) + 3
              AND NOT EXISTS (
                  SELECT 1 FROM "PURI_CBS_VIEW"."TD_NOTIFICATION" n
                  WHERE n.TYPE_CODE = 'EMI_DUE'
                    AND n.TARGET_ACCOUNT_NO = l.LOAN_ID
                    AND n.CREATED_DT >= TRUNC(SYSDATE) - 5
              )
        `
    },
    LOAN_OVERDUE: {
        name: 'JOB_LOAN_OVERDUE',
        type_code: 'LOAN_OVERDUE',
        category: 'LOAN',
        priority: 'URGENT',
        route: '/loan_details',
        query: `
            SELECT 
                l.LOAN_ID AS ACCOUNT_NO,
                l.CUST_ID,
                c.CUST_NAME,
                c.PHONE_NO,
                l.OVERDUE_AMOUNT AS AMOUNT,
                ROUND(SYSDATE - l.NEXT_DUE_DT) AS DAYS
            FROM "PURI_CBS_VIEW"."TD_LOAN" l
            JOIN "PURI_CBS_VIEW"."MM_CUSTOMER" c ON l.CUST_ID = c.CUST_ID
            WHERE l.STATUS = 'ACTIVE'
              AND l.OVERDUE_AMOUNT > 0
              AND l.NEXT_DUE_DT < TRUNC(SYSDATE)
              AND NOT EXISTS (
                  SELECT 1 FROM "PURI_CBS_VIEW"."TD_NOTIFICATION" n
                  WHERE n.TYPE_CODE = 'LOAN_OVERDUE'
                    AND n.TARGET_ACCOUNT_NO = l.LOAN_ID
                    AND n.CREATED_DT >= TRUNC(SYSDATE) - 7
              )
        `
    },
    RD_DUE: {
        name: 'JOB_RD_DUE',
        type_code: 'RD_DUE',
        category: 'DEPOSIT',
        priority: 'NORMAL',
        route: '/deposit_details',
        query: `
            SELECT 
                d.ACC_NUM AS ACCOUNT_NO,
                d.CUST_ID,
                c.CUST_NAME,
                c.PHONE_NO,
                d.INSTALMENT_AMT AS AMOUNT,
                TO_CHAR(d.NEXT_DUE_DT, 'DD-Mon-YYYY') AS DUE_DATE
            FROM "PURI_CBS_VIEW"."TD_DEPOSIT" d
            JOIN "PURI_CBS_VIEW"."MM_CUSTOMER" c ON d.CUST_ID = c.CUST_ID
            WHERE d.PROD_TYPE = 'RD'
              AND d.STATUS = 'ACTIVE'
              AND d.NEXT_DUE_DT BETWEEN TRUNC(SYSDATE) AND TRUNC(SYSDATE) + 5
              AND NOT EXISTS (
                  SELECT 1 FROM "PURI_CBS_VIEW"."TD_NOTIFICATION" n
                  WHERE n.TYPE_CODE = 'RD_DUE'
                    AND n.TARGET_ACCOUNT_NO = d.ACC_NUM
                    AND n.CREATED_DT >= TRUNC(SYSDATE) - 15
              )
        `
    },
    FD_MATURITY: {
        name: 'JOB_FD_MATURITY',
        type_code: 'FD_MATURITY',
        category: 'DEPOSIT',
        priority: 'NORMAL',
        route: '/deposit_details',
        query: `
            SELECT 
                d.ACC_NUM AS ACCOUNT_NO,
                d.CUST_ID,
                c.CUST_NAME,
                c.PHONE_NO,
                d.PRINCIPAL_AMT AS AMOUNT,
                TO_CHAR(d.MATURITY_DT, 'DD-Mon-YYYY') AS DUE_DATE
            FROM "PURI_CBS_VIEW"."TD_DEPOSIT" d
            JOIN "PURI_CBS_VIEW"."MM_CUSTOMER" c ON d.CUST_ID = c.CUST_ID
            WHERE d.PROD_TYPE IN ('FD', 'MIS', 'RIP')
              AND d.STATUS = 'ACTIVE'
              AND d.MATURITY_DT BETWEEN TRUNC(SYSDATE) AND TRUNC(SYSDATE) + 30
              AND NOT EXISTS (
                  SELECT 1 FROM "PURI_CBS_VIEW"."TD_NOTIFICATION" n
                  WHERE n.TYPE_CODE = 'FD_MATURITY'
                    AND n.TARGET_ACCOUNT_NO = d.ACC_NUM
                    AND n.CREATED_DT >= TRUNC(SYSDATE) - 20
              )
        `
    },
    KYC_EXPIRY: {
        name: 'JOB_KYC_EXPIRY',
        type_code: 'KYC_EXPIRY',
        category: 'KYC',
        priority: 'HIGH',
        route: '/kyc_update',
        query: `
            SELECT 
                c.CUST_ID,
                c.CUST_NAME,
                c.PHONE_NO,
                TO_CHAR(c.KYC_EXPIRY_DT, 'DD-Mon-YYYY') AS DUE_DATE
            FROM "PURI_CBS_VIEW"."MM_CUSTOMER" c
            WHERE c.STATUS = 'ACTIVE'
              AND (c.KYC_EXPIRY_DT <= TRUNC(SYSDATE) + 30 OR c.KYC_STATUS = 'RENEWAL_DUE')
              AND NOT EXISTS (
                  SELECT 1 FROM "PURI_CBS_VIEW"."TD_NOTIFICATION" n
                  WHERE n.TYPE_CODE = 'KYC_EXPIRY'
                    AND n.SEND_USER_ID = c.CUST_ID
                    AND n.CREATED_DT >= TRUNC(SYSDATE) - 30
              )
        `
    },
    INTEREST_CREDITED: {
        name: 'JOB_INTEREST_CREDITED',
        type_code: 'INTEREST_CREDITED',
        category: 'DEPOSIT',
        priority: 'NORMAL',
        route: '/statement',
        query: `
            SELECT 
                t.ACC_NUM AS ACCOUNT_NO,
                t.CUST_ID,
                c.CUST_NAME,
                c.PHONE_NO,
                t.AMOUNT,
                t.PARTICULAR AS PERIOD,
                t.PROD_NAME AS ACCOUNT_TYPE
            FROM "PURI_CBS_VIEW"."TD_ACCOUNT_TRANS" t
            JOIN "PURI_CBS_VIEW"."MM_CUSTOMER" c ON t.CUST_ID = c.CUST_ID
            WHERE t.TRANS_TYPE = 'CR'
              AND t.TRANS_CODE = 'INTEREST'
              AND t.TRANS_DT >= TRUNC(SYSDATE) - 1
              AND NOT EXISTS (
                  SELECT 1 FROM "PURI_CBS_VIEW"."TD_NOTIFICATION" n
                  WHERE n.TYPE_CODE = 'INTEREST_CREDITED'
                    AND n.TARGET_ACCOUNT_NO = t.ACC_NUM
                    AND n.CREATED_DT >= TRUNC(SYSDATE) - 2
              )
        `
    },
    DORMANT_WARNING: {
        name: 'JOB_DORMANT_WARNING',
        type_code: 'DORMANT_WARNING',
        category: 'ACCOUNT',
        priority: 'HIGH',
        route: '/statement',
        query: `
            SELECT 
                a.ACC_NUM AS ACCOUNT_NO,
                a.CUST_ID,
                c.CUST_NAME,
                c.PHONE_NO,
                '11 Months' AS INACTIVE_PERIOD
            FROM "PURI_CBS_VIEW"."TD_ACCOUNT" a
            JOIN "PURI_CBS_VIEW"."MM_CUSTOMER" c ON a.CUST_ID = c.CUST_ID
            WHERE a.STATUS = 'ACTIVE'
              AND a.LAST_TXN_DT <= ADD_MONTHS(TRUNC(SYSDATE), -11)
              AND NOT EXISTS (
                  SELECT 1 FROM "PURI_CBS_VIEW"."TD_NOTIFICATION" n
                  WHERE n.TYPE_CODE = 'DORMANT_WARNING'
                    AND n.TARGET_ACCOUNT_NO = a.ACC_NUM
                    AND n.CREATED_DT >= TRUNC(SYSDATE) - 60
              )
        `
    }
};

async function runAutoJob(jobCode, mode = 'preview', io) {
    const job = AUTO_JOBS[jobCode];
    if (!job) return { suc: 0, msg: `Invalid auto job code: ${jobCode}` };

    const scanRes = await executeSql(job.query);
    const candidates = (scanRes.suc && scanRes.result.rows) ? scanRes.result.rows : [];

    if (mode === 'preview') {
        return {
            suc: 1,
            job_code: jobCode,
            job_name: job.name,
            mode: 'preview',
            candidates_found: candidates.length,
            preview_list: candidates.slice(0, 20)
        };
    }

    // Execute Mode: Insert into TD_NOTIFICATION and dispatch FCM push
    let created = 0;
    let pushSent = 0;

    for (const item of candidates) {
        const title = `${job.name.replace('JOB_', '').replace('_', ' ')} Alert`;
        const message = `Dear ${item.CUST_NAME || 'Member'}, alert regarding account ${item.ACCOUNT_NO || ''}. Please review in mobile app.`;
        const custId = item.CUST_ID || '';

        const insSql = `
            INSERT INTO "PURI_CBS_VIEW"."TD_NOTIFICATION" (
                SL_NO, NARRATION, SEND_USER_ID, VIEW_FLAG, CREATED_BY, CREATED_DT,
                TITLE, TYPE_CODE, CATEGORY, IS_AUTO, TARGET_AUDIENCE,
                TARGET_ACCOUNT_NO, ACTION_ROUTE, PRIORITY, SEND_PUSH, PUSH_STATUS, STATUS
            ) VALUES (
                NVL((SELECT MAX(SL_NO) FROM "PURI_CBS_VIEW"."TD_NOTIFICATION"), 0) + 1,
                :0, :1, 'N', 'SYSTEM_CRON', SYSDATE,
                :2, :3, :4, 'Y', 'INDIVIDUAL',
                :5, :6, :7, 'Y', 'PENDING', 'ACTIVE'
            )
        `;
        await executeSql(insSql, [
            message,
            custId,
            title,
            job.type_code,
            job.category,
            item.ACCOUNT_NO || null,
            job.route,
            job.priority
        ]);
        created++;

        // Push to active device tokens for this customer
        const tokenRes = await executeSql(`SELECT FCM_TOKEN FROM "PURI_CBS_VIEW"."TD_USER_DEVICE_TOKEN" WHERE CUST_ID = :0 AND IS_ACTIVE = 'Y'`, [custId]);
        if (tokenRes.suc && tokenRes.result.rows && tokenRes.result.rows.length > 0) {
            const tokens = tokenRes.result.rows.map(r => r.FCM_TOKEN).filter(Boolean);
            const pRes = await sendFcmPush({
                tokens,
                title,
                body: message,
                priority: job.priority,
                data: { type_code: job.type_code, route: job.route }
            });
            if (pRes.success) pushSent++;
        }
    }

    // Log run into TD_NOTIFICATION_BATCH_LOG
    const logSql = `
        INSERT INTO "PURI_CBS_VIEW"."TD_NOTIFICATION_BATCH_LOG" (
            LOG_ID, JOB_NAME, START_TIME, END_TIME, TOTAL_SCANNED,
            NOTIFICATIONS_CREATED, PUSH_SENT, PUSH_FAILED, STATUS
        ) VALUES (
            NVL((SELECT MAX(LOG_ID) FROM "PURI_CBS_VIEW"."TD_NOTIFICATION_BATCH_LOG"), 1000) + 1,
            :0, SYSTIMESTAMP, SYSTIMESTAMP, :1, :2, :3, 0, 'SUCCESS'
        )
    `;
    await executeSql(logSql, [job.name, candidates.length, created, pushSent]);

    if (io) {
        try { io.emit('notification_bell_update', { job_code: jobCode }); } catch (e) {}
    }

    return {
        suc: 1,
        job_code: jobCode,
        job_name: job.name,
        mode: 'execute',
        total_scanned: candidates.length,
        notifications_created: created,
        push_sent: pushSent
    };
}

/**
 * 12. Security Alert: Dispatch Push & In-App Notification for failed login attempts / account lock
 */
async function sendSecurityAlertNotification({ phone_no, cust_id, remaining_attempts, is_locked, device_id, io }) {
    try {
        const cleanPhone = phone_no ? (phone_no.length > 10 ? phone_no.slice(-10) : phone_no) : '';
        const cleanCust = cust_id && cust_id !== 'null' ? cust_id : '';
        
        const title = is_locked 
            ? 'Security Alert: Account Locked' 
            : 'Security Alert: Failed Login Attempt';
            
        const message = is_locked
            ? 'Your PURDCS account has been locked due to consecutive failed login attempts on your device. Please contact Admin to unlock your account.'
            : `A wrong PIN was entered on your device. You have ${remaining_attempts} attempt${remaining_attempts > 1 ? 's' : ''} left before your account is locked. If you forgot your password, please reset it.`;

        // 1. Fetch active device tokens for this phone/customer
        let tokens = [];
        let tokenSql = `SELECT FCM_TOKEN FROM "PURI_CBS_VIEW"."TD_USER_DEVICE_TOKEN" WHERE IS_ACTIVE = 'Y' AND (PHONE_NO = :0`;
        let params = [cleanPhone];
        if (cleanCust) {
            tokenSql += ` OR CUST_ID = :1`;
            params.push(cleanCust);
        }
        tokenSql += `)`;

        const tokenRes = await executeSql(tokenSql, params);
        if (tokenRes.suc && tokenRes.result.rows && tokenRes.result.rows.length > 0) {
            tokens = tokenRes.result.rows.map(r => r.FCM_TOKEN).filter(Boolean);
        }

        // 2. Dispatch FCM Push Notification to the user's device
        let pushResult = null;
        if (tokens.length > 0) {
            pushResult = await sendFcmPush({
                tokens,
                title,
                body: message,
                priority: 'urgent',
                data: {
                    type: 'SECURITY_ALERT',
                    event: is_locked ? 'ACCOUNT_LOCKED' : 'FAILED_LOGIN',
                    remaining_attempts: remaining_attempts.toString(),
                    phone_no: cleanPhone,
                    device_id: device_id || ''
                }
            });
        }

        // 3. Insert record into TD_NOTIFICATION (in-app alerts)
        try {
            const insSql = `
                INSERT INTO "PURI_CBS_VIEW"."TD_NOTIFICATION" (
                    SL_NO, NARRATION, SEND_USER_ID, VIEW_FLAG, CREATED_BY, CREATED_DT,
                    TITLE, TYPE_CODE, CATEGORY, IS_AUTO, TARGET_AUDIENCE, PRIORITY, SEND_PUSH, PUSH_STATUS, STATUS
                ) VALUES (
                    NVL((SELECT MAX(SL_NO) FROM "PURI_CBS_VIEW"."TD_NOTIFICATION"), 0) + 1,
                    :0, :1, 'N', 'SECURITY_SYSTEM', SYSDATE,
                    :2, 'SECURITY_ALERT', 'SECURITY', 'Y', 'INDIVIDUAL', 'URGENT', 'Y',
                    '${pushResult && pushResult.success ? 'SENT' : 'SKIPPED'}', 'ACTIVE'
                )
            `;
            await executeSql(insSql, [message, cleanCust || cleanPhone, title]);
        } catch (dbErr) {
            console.warn('[NotificationController] Warning saving security alert to TD_NOTIFICATION:', dbErr.message);
        }

        // 4. Emit real-time Socket.IO events if active
        if (io) {
            try {
                io.emit('notification', {
                    user_id: cleanPhone,
                    title,
                    narration: message,
                    type: 'SECURITY_ALERT',
                    remaining_attempts
                });
                io.emit('notification_bell_update', { user_id: cleanPhone });
            } catch (sockErr) {
                console.warn('[NotificationController] Socket emit error:', sockErr.message);
            }
        }

        return { suc: 1, pushResult };
    } catch (err) {
        console.error('[NotificationController] sendSecurityAlertNotification error:', err.message);
        return { suc: 0, error: err.message };
    }
}

/**
 * 13. Security Alert: Dispatch Push & In-App Notification when account is unlocked by Admin
 */
async function sendAccountUnlockedNotification({ phone_no, cust_id, admin_user, io }) {
    try {
        const cleanPhone = phone_no ? (phone_no.length > 10 ? phone_no.slice(-10) : phone_no) : '';
        const cleanCust = cust_id && cust_id !== 'null' ? cust_id : '';
        const adminName = admin_user || 'Administrator';
        
        const title = 'Account Unlocked';
        const message = `Your PURDCS account has been unlocked by ${adminName}. You can now log in securely using your registered PIN.`;

        // 1. Fetch active device tokens
        let tokens = [];
        let tokenSql = `SELECT FCM_TOKEN FROM "PURI_CBS_VIEW"."TD_USER_DEVICE_TOKEN" WHERE IS_ACTIVE = 'Y' AND (PHONE_NO = :0`;
        let params = [cleanPhone];
        if (cleanCust) {
            tokenSql += ` OR CUST_ID = :1`;
            params.push(cleanCust);
        }
        tokenSql += `)`;

        const tokenRes = await executeSql(tokenSql, params);
        if (tokenRes.suc && tokenRes.result.rows && tokenRes.result.rows.length > 0) {
            tokens = tokenRes.result.rows.map(r => r.FCM_TOKEN).filter(Boolean);
        }

        // 2. Dispatch FCM Push
        let pushResult = null;
        if (tokens.length > 0) {
            pushResult = await sendFcmPush({
                tokens,
                title,
                body: message,
                priority: 'high',
                data: {
                    type: 'SECURITY_ALERT',
                    event: 'ACCOUNT_UNLOCKED',
                    phone_no: cleanPhone
                }
            });
        }

        // 3. Insert record into TD_NOTIFICATION
        try {
            const insSql = `
                INSERT INTO "PURI_CBS_VIEW"."TD_NOTIFICATION" (
                    SL_NO, NARRATION, SEND_USER_ID, VIEW_FLAG, CREATED_BY, CREATED_DT,
                    TITLE, TYPE_CODE, CATEGORY, IS_AUTO, TARGET_AUDIENCE, PRIORITY, SEND_PUSH, PUSH_STATUS, STATUS
                ) VALUES (
                    NVL((SELECT MAX(SL_NO) FROM "PURI_CBS_VIEW"."TD_NOTIFICATION"), 0) + 1,
                    :0, :1, 'N', 'ADMIN_PORTAL', SYSDATE,
                    :2, 'SECURITY_ALERT', 'SECURITY', 'Y', 'INDIVIDUAL', 'HIGH', 'Y',
                    '${pushResult && pushResult.success ? 'SENT' : 'SKIPPED'}', 'ACTIVE'
                )
            `;
            await executeSql(insSql, [message, cleanCust || cleanPhone, title]);
        } catch (dbErr) {
            console.warn('[NotificationController] Warning saving unlock alert to TD_NOTIFICATION:', dbErr.message);
        }

        // 4. Emit Socket.IO
        if (io) {
            try {
                io.emit('notification', {
                    user_id: cleanPhone,
                    title,
                    narration: message,
                    type: 'SECURITY_ALERT'
                });
                io.emit('notification_bell_update', { user_id: cleanPhone });
            } catch (sockErr) {}
        }

        return { suc: 1, pushResult };
    } catch (err) {
        console.error('[NotificationController] sendAccountUnlockedNotification error:', err.message);
        return { suc: 0, error: err.message };
    }
}

module.exports = {
    registerDeviceToken,
    unregisterDeviceToken,
    getUserNotifications,
    getUnreadCount,
    markNotificationAsRead,
    markAllNotificationsAsRead,
    deleteNotification,
    sendManualNotification,
    getNotificationHistory,
    getNotificationStats,
    getNotificationTemplates,
    runAutoJob,
    sendFcmPush,
    sendSecurityAlertNotification,
    sendAccountUnlockedNotification
};
