/**
 * ============================================================================
 * MOBILE NOTIFICATION API ROUTER
 * PURDCS Mobile Banking (Puri Service Urban & Rural Development Co-operative Society)
 * ============================================================================
 * Mount path: /api/notification
 * ============================================================================
 */

const express = require('express');
const notificationApiRouter = express.Router();
const notificationCtrl = require('../controller/notificationController');

/**
 * 1. POST /api/notification/register_device
 * Register or update device push token
 */
notificationApiRouter.post('/register_device', async (req, res) => {
    try {
        const { cust_id, phone_no, fcm_token, platform, device_model, os_version, app_version } = req.body;
        const result = await notificationCtrl.registerDeviceToken({
            cust_id,
            phone_no,
            fcm_token,
            platform,
            device_model,
            os_version,
            app_version
        });
        return res.json(result);
    } catch (err) {
        console.error('[API] /register_device error:', err);
        return res.status(500).json({ suc: 0, msg: 'Error registering device token' });
    }
});

/**
 * 2. POST /api/notification/unregister_device
 * Unregister device token on logout
 */
notificationApiRouter.post('/unregister_device', async (req, res) => {
    try {
        const { fcm_token } = req.body;
        const result = await notificationCtrl.unregisterDeviceToken(fcm_token);
        return res.json(result);
    } catch (err) {
        console.error('[API] /unregister_device error:', err);
        return res.status(500).json({ suc: 0, msg: 'Error unregistering device' });
    }
});

/**
 * 3. GET /api/notification/list
 * Fetch notifications for user with optional category & unread filters
 */
notificationApiRouter.get('/list', async (req, res) => {
    try {
        const { cust_id, phone_no, category, unread_only } = req.query;
        const result = await notificationCtrl.getUserNotifications({
            cust_id,
            phone_no,
            category,
            unread_only: unread_only === 'true' || unread_only === '1'
        });
        return res.json(result);
    } catch (err) {
        console.error('[API] /list error:', err);
        return res.status(500).json({ suc: 0, msg: 'Error fetching notifications' });
    }
});

/**
 * 4. GET /api/notification/unread_count
 * Quick lightweight endpoint for mobile bell badge
 */
notificationApiRouter.get('/unread_count', async (req, res) => {
    try {
        const { cust_id, phone_no } = req.query;
        const result = await notificationCtrl.getUnreadCount({ cust_id, phone_no });
        return res.json(result);
    } catch (err) {
        console.error('[API] /unread_count error:', err);
        return res.json({ suc: 1, unread_count: 0 });
    }
});

/**
 * 5. POST /api/notification/mark_read
 * Mark single notification as read
 */
notificationApiRouter.post('/mark_read', async (req, res) => {
    try {
        const { notification_id, cust_id, phone_no } = req.body;
        const result = await notificationCtrl.markNotificationAsRead({ notification_id, cust_id, phone_no });
        return res.json(result);
    } catch (err) {
        console.error('[API] /mark_read error:', err);
        return res.status(500).json({ suc: 0, msg: 'Error marking notification as read' });
    }
});

/**
 * 6. POST /api/notification/mark_all_read
 * Mark all notifications as read for customer
 */
notificationApiRouter.post('/mark_all_read', async (req, res) => {
    try {
        const { cust_id, phone_no } = req.body;
        const result = await notificationCtrl.markAllNotificationsAsRead({ cust_id, phone_no });
        return res.json(result);
    } catch (err) {
        console.error('[API] /mark_all_read error:', err);
        return res.status(500).json({ suc: 0, msg: 'Error marking all notifications as read' });
    }
});

/**
 * 7. POST /api/notification/delete
 * Dismiss notification for user
 */
notificationApiRouter.post('/delete', async (req, res) => {
    try {
        const { notification_id, cust_id, phone_no } = req.body;
        const result = await notificationCtrl.deleteNotification({ notification_id, cust_id, phone_no });
        return res.json(result);
    } catch (err) {
        console.error('[API] /delete error:', err);
        return res.status(500).json({ suc: 0, msg: 'Error dismissing notification' });
    }
});

module.exports = { notificationApiRouter };
