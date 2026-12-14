const { F_Select, Api_Insert, SendNotification, F_Delete } = require("../controller/masterController");
const notificationCtrl = require("../controller/notificationController");
const { chkUser, resetFailedAttempts, unlockUserAccountInDb } = require("./appApiRouter");

const express = require("express"),
  adminRouter = express.Router(),
  dateFormat = require("dateformat"),
  bcrypt = require("bcrypt");

const request = require('request');

var db_id = 5;

adminRouter.use((req, res, next) => {
  var url = req.path;
  var user = req.session.user;
  if (url == "/login" || user) {
    next();
  } else {
    res.redirect("/admin/login");
  }
});

adminRouter.get('/', (req, res) => {
  res.redirect("/admin/login");
})

adminRouter.get("/dashboard", (req, res) => {
  res.render("dashboard/view", { active: 'dashboard' });
});

// DASHBOARD DATA (JSON). Each widget query is independent: a failure yields null for that widget only.
adminRouter.get("/dashboard_data", async (req, res) => {
  const q = async (fields, table_name, where, order, flag) => {
    const r = await F_Select(db_id, fields, table_name, where, order, flag);
    return r.suc > 0 ? r.msg : null;
  };
  const [users, customers, reqByType, reqByStatus, reqTrend, loginTrend, devices, feedback,
    ratings, notif, recentReq, recentFeedback, recentNotif] = await Promise.all([
    // md_user.last_login is VARCHAR2 'yyyy-mm-dd HH24:MI:SS', so compare the ISO date prefix as text.
    q("COUNT(*) total, NVL(SUM(CASE WHEN SUBSTR(last_login,1,10) = TO_CHAR(SYSDATE,'YYYY-MM-DD') THEN 1 ELSE 0 END),0) today, NVL(SUM(CASE WHEN SUBSTR(last_login,1,10) >= TO_CHAR(SYSDATE-6,'YYYY-MM-DD') THEN 1 ELSE 0 END),0) week, NVL(SUM(CASE WHEN SUBSTR(last_login,1,10) >= TO_CHAR(SYSDATE-29,'YYYY-MM-DD') THEN 1 ELSE 0 END),0) month",
      "md_user", "user_type != 'A'", null, 0),
    q("COUNT(*) total, NVL(SUM(CASE WHEN app_flag = 'Y' THEN 1 ELSE 0 END),0) app_users", "mm_customer", null, null, 0),
    q("req_flag, COUNT(*) cnt", "td_request", null, "GROUP BY req_flag", 1),
    q("NVL(update_flag,'P') status, COUNT(*) cnt", "td_request", null, "GROUP BY NVL(update_flag,'P')", 1),
    q("TO_CHAR(TRUNC(req_dt),'YYYY-MM-DD') dt, COUNT(*) cnt", "td_request", "req_dt >= TRUNC(SYSDATE)-13", "GROUP BY TRUNC(req_dt)", 1),
    q("SUBSTR(last_login,1,10) dt, COUNT(*) cnt", "md_user", "user_type != 'A' AND SUBSTR(last_login,1,10) >= TO_CHAR(SYSDATE-13,'YYYY-MM-DD')", "GROUP BY SUBSTR(last_login,1,10)", 1),
    q("NVL(device_type,'Unknown') device_type, COUNT(*) cnt", "md_user", "user_type != 'A'", "GROUP BY NVL(device_type,'Unknown')", 1),
    q("COUNT(*) total, ROUND(NVL(AVG(rating),0),2) avg_rating", "td_feedback", null, null, 0),
    q("rating, COUNT(*) cnt", "td_feedback", null, "GROUP BY rating ORDER BY rating", 1),
    q("COUNT(*) total", "td_notification", null, null, 0),
    q("*", "(SELECT a.sl_no, a.req_dt, a.req_flag, a.acc_type_name, a.acc_no, NVL(a.update_flag,'P') update_flag, b.first_name, b.phone FROM td_request a, mm_customer b WHERE a.req_cust_id = b.cust_cd ORDER BY a.sl_no DESC)", "ROWNUM <= 8", null, 1),
    q("*", "(SELECT sl_no, rating, remarks, created_by, created_at FROM td_feedback ORDER BY sl_no DESC)", "ROWNUM <= 5", null, 1),
      q("*", "(SELECT sl_no, narration message, CREATED_DT send_dt, created_by send_by FROM td_notification ORDER BY sl_no DESC)", "ROWNUM <= 5", null, 1),
  ]);
  res.send({ users, customers, reqByType, reqByStatus, reqTrend, loginTrend, devices, feedback, ratings, notif, recentReq, recentFeedback, recentNotif });
});

adminRouter.get("/login", (req, res) => {
  res.render("login/login");
});

adminRouter.post("/login", async (req, res) => {
  var data = req.body;
  var userId = data.user_id;
  var pax_id = db_id,
    fields = "user_cd, last_login, mpin, active_status, user_name",
    table_name = "md_user",
    where = `user_cd ='${userId}' AND USER_TYPE = 'A'`,
    order = null,
    flag = 0;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
  if (resDt.suc > 0) {
    if (await bcrypt.compare(data.password, resDt.msg["MPIN"])) {
      req.session.user = resDt.msg;
      res.redirect("/admin/dashboard");
    } else {
      req.session.message = {
        type: "warning",
        message: "Please check your user-id or password",
      };
      res.redirect("/admin/login");
    }
  } else {
    req.session.message = {
      type: "warning",
      message: "Please check your user-id or password",
    };
    res.redirect("/admin/login");
  }
});

const getCalList = (id) => {
  return new Promise(async (resolve, reject) => {
    var pax_id = db_id,
      fields = "SL_NO, CAL_DT, CAL_EVENT",
      table_name = "td_calendar",
      where = id > 0 ? `sl_no = ${parseInt(id, 10)}` : "",
      order = id > 0 ? null : "ORDER BY CAL_DT DESC, SL_NO DESC",
      flag = id > 0 ? 0 : 1;
    var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
    resolve(resDt);
  });
};

adminRouter.get('/calendar', async (req, res) => {
  var id = null;
  var resDt = await getCalList(id);
  res.render("admin/calendar_view", {
    cal_dt: resDt,
    heading: "Calendar",
    sub_heading: "Calendar List",
    dateFormat,
    active: 'calendar'
  });
})

adminRouter.get('/calendar_edit', async (req, res) => {
  var id = req.query.id > 0 ? req.query.id : null;
  var calDt = null;
  if (id > 0) {
    var res_dt = await getCalList(id);
    calDt = res_dt.suc > 0 ? res_dt.msg : null;
  }
  res.render("admin/calendar_edit", {
    cal_data: calDt,
    heading: "Calendar",
    sub_heading: "Calendar Edit",
    dateFormat,
    active: 'calendar'
  });
})

adminRouter.post('/calendar_edit', async (req, res) => {
  var data = req.body;
  var datetime = dateFormat(new Date(), "yyyy-mm-dd HH:MM:ss"),
    user = (req.session && req.session.user && req.session.user.USER_NAME) ? req.session.user.USER_NAME : 'ADMIN',
    id = parseInt(data.sl_no, 10) || 0;
  var calEvent = (data.cal_event || '').toString().trim();
  if (!data.cal_dt || !calEvent) {
    req.session.message = {
      type: "danger",
      message: "Please enter both Date and Event description.",
    };
    return res.redirect("/admin/calendar_edit?id=" + id);
  }
  var pax_id = db_id,
    table_name = "TD_CALENDAR",
    fields = id > 0 ? "CAL_DT = :0, CAL_EVENT = :1, MODIFIED_BY = :2, MODIFIED_DT = :3" : "SL_NO, CAL_DT, CAL_EVENT, CREATED_BY, CREATED_DT",
    fieldIndex = id > 0 ? null : "((SELECT Nvl(MAX(SL_NO),0)+1 FROM TD_CALENDAR), :0, :1, :2, :3)",
    values = [dateFormat(data.cal_dt, "dd-mmm-yy"), calEvent, user, dateFormat(datetime, "dd-mmm-yy")],
    where = id > 0 ? `SL_NO = ${id}` : null,
    flag = id > 0 ? 1 : 0;
  var resDt = await Api_Insert(
    pax_id,
    table_name,
    fields,
    fieldIndex,
    values,
    where,
    flag
  );
  if (resDt.suc > 0) {
    req.session.message = {
      type: "success",
      message: "Successfully Updated",
    };
    res.redirect("/admin/calendar");
  } else {
    req.session.message = {
      type: "danger",
      message: "Data Not Inserted!!",
    };
    res.redirect("/admin/calendar_edit?id=" + id);
  }
})

adminRouter.get('/calendar_delete', async (req, res) => {
  var id = req.query.id;
  var resDt = await F_Delete(db_id, 'td_calendar', `sl_no = ${id}`);
  if (resDt.suc > 0) {
    req.session.message = {
      type: "success",
      message: "Successfully Deleted",
    };
    res.redirect("/admin/calendar");
  } else {
    req.session.message = {
      type: "danger",
      message: "Please try again later!!",
    };
    res.redirect("/admin/calendar");
  }
})

const getNotifyList = (id) => {
  return new Promise(async (resolve, reject) => {
    var pax_id = db_id,
      fields = "SL_NO, NARRATION, SEND_USER_ID, VIEW_FLAG, CREATED_BY, TO_CHAR(CREATED_DT, 'YYYY-MM-DD HH24:MI:SS') CREATED_DT, NVL(TITLE, 'PURDCS Alert') TITLE, NVL(TYPE_CODE, 'GENERAL') TYPE_CODE, NVL(CATEGORY, 'GENERAL') CATEGORY, NVL(PRIORITY, 'NORMAL') PRIORITY, NVL(TARGET_AUDIENCE, 'INDIVIDUAL') TARGET_AUDIENCE",
      table_name = "TD_NOTIFICATION",
      where = id > 0 ? `SL_NO = ${id}` : "",
      order = "ORDER BY SL_NO DESC",
      flag = id > 0 ? 0 : 1;
    var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
    resolve(resDt);
  });
};

adminRouter.get('/notification', async (req, res) => {
  var id = null;
  var resDt = await getNotifyList(id);
  res.render("notification/entry", {
    notify_dt: resDt,
    heading: "Notification",
    sub_heading: "Notification List",
    dateFormat,
    active: 'notification'
  });
});

// Admin sends manual notification (AJAX)
adminRouter.post('/notification/send_manual', async (req, res) => {
  var user = req.session.user ? req.session.user.USER_NAME : 'ADMIN';
  var payload = { ...req.body, created_by: user };
  var result = await notificationCtrl.sendManualNotification(payload, req.io);
  res.json(result);
});

// Form POST fallback for /admin/notification
adminRouter.post('/notification', async (req, res) => {
  var user = req.session.user ? req.session.user.USER_NAME : 'ADMIN';
  var data = req.body;
  var payload = {
    title: data.title || 'PURDCS Alert',
    message: data.narration || data.message || '',
    type_code: data.type_code || 'GENERAL',
    category: data.category || 'GENERAL',
    target_audience: (data.user_id === 'all') ? 'ALL' : 'INDIVIDUAL',
    target_cust_id: data.user_id,
    send_push: true,
    created_by: user
  };
  var result = await notificationCtrl.sendManualNotification(payload, req.io);
  if (result.suc > 0) {
    req.session.message = { type: "success", message: "Successfully Sent Notification" };
  } else {
    req.session.message = { type: "danger", message: result.msg || "Error sending notification" };
  }
  res.redirect('/admin/notification');
});

// Run automated scan job
adminRouter.post('/notification/run_auto_job', async (req, res) => {
  var job_code = req.body.job_code;
  var mode = req.body.mode || 'preview';
  var result = await notificationCtrl.runAutoJob(job_code, mode, req.io);
  res.json(result);
});

// Notification stats
adminRouter.get('/notification/stats', async (req, res) => {
  var result = await notificationCtrl.getNotificationStats();
  res.json(result);
});

// Notification templates
adminRouter.get('/notification/templates', async (req, res) => {
  var result = await notificationCtrl.getNotificationTemplates();
  res.json(result);
});

adminRouter.get('/notification_delete', async (req, res) => {
  var id = req.query.id;
  var resDt = await F_Delete(db_id, 'td_notification', `sl_no = ${id}`);
  if (resDt.suc > 0) {
    req.session.message = {
      type: "success",
      message: "Successfully Deleted",
    };
  } else {
    req.session.message = {
      type: "danger",
      message: "Please try again later!!",
    };
  }
  res.redirect("/admin/notification");
});

adminRouter.get('/reset_mpin', (req, res) => {
  res.render('reset_mpin/reset', {
    heading: "Reset mPIN",
    sub_heading: "Reset mPIN",
    dateFormat,
    active: 'reset_mpin'
  })
})

adminRouter.post('/reset_mpin', async (req, res) => {
  var data = req.body;
  var phone_no = data.user_id,
    remarks = data.remarks;
  var otp = Math.floor(1000 + Math.random() * 9000);
  var text = `Dear User, ${otp} is your Bikash verification code. Do not share it with anyone.-SYNERGIC`;
  console.log(text);
  var chk_user = await chkUser(phone_no);
  if (chk_user.suc > 0) {
    var options = {
      'method': 'GET',
      'url': 'https://bulksms.sssplsales.in/api/api_http.php?username=SYNERGIC&password=SYN@526RGC&senderid=SYNRGC&to=' + phone_no + '&text=' + text + '&route=Informative&type=text',
      'headers': {}
    };
    request(options, async (error, response) => {
      if (error) {
        req.session.message = {
          type: "danger",
          message: "Otp Not Sent",
        };
        res.redirect("/admin/reset_mpin");
      } else {
        var resdt = await resetMpin(phone_no, otp, remarks);
        if(resdt.suc > 0){
          req.session.message = {
            type: "success",
            message: "mPIN updated successfully",
          };
          res.redirect("/admin/reset_mpin");
        } else {
          req.session.message = {
            type: "danger",
            message: "mPIN not updated successfully",
          };
          res.redirect("/admin/reset_mpin");
        }
      }
    });
  } else {
    req.session.message = {
      type: "danger",
      message: "User Doesnot Exist",
    };
    res.redirect("/admin/reset_mpin");
  }
})

const resetMpin = (phone_no, pin, remarks) => {
  var pass = bcrypt.hashSync(pin.toString(), 10);
  var datetime = dateFormat(new Date(), "yyyy-mm-dd HH:MM:ss");

  return new Promise(async (resolve, reject) => {
    var pax_id = db_id,
      table_name = "MD_USER",
      fields = `MPIN = :0, RESET_REMARKS = :1, MODIFIED_BY = :2, MODIFIED_DT = :3`,
      fieldIndex = null,
      values = [pass, remarks, phone_no.split(' ').join(''), dateFormat(datetime, "dd-mmm-yy")],
      where = `USER_CD = '${phone_no.split(' ').join('')}'`,
      flag = 1;
    var resDt = await Api_Insert(
      pax_id,
      table_name,
      fields,
      fieldIndex,
      values,
      where,
      flag
    );
    resolve(resDt)
  })
}

// ----------------------------------------------------
// DEVICE SHIFT & BINDING SYSTEM
// ----------------------------------------------------
const shiftDeviceBinding = (userId, remarks, adminUser) => {
  return new Promise(async (resolve, reject) => {
    var cleanUserId = userId ? userId.toString().split(' ').join('') : '';
    cleanUserId = cleanUserId.length > 10 ? cleanUserId.slice(-10) : cleanUserId;
    if (!cleanUserId) {
      return resolve({ suc: 0, msg: "Invalid User Phone Number" });
    }

    if (typeof resetFailedAttempts === 'function') {
      resetFailedAttempts(cleanUserId);
    }

    var datetime = dateFormat(new Date(), "yyyy-mm-dd HH:MM:ss");
    var shiftRemarks = remarks && remarks.trim() !== '' ? remarks.trim() : 'Device shifted by admin for new handset';
    var user = adminUser || 'SUPER_ADMIN';

    var pax_id = db_id,
      table_name = "MD_USER",
      fields = `DEVICE_ID = :0, PUBLIC_KEY = :1, DEVICE_TYPE = :2, ACTIVE_STATUS = :3, RESET_REMARKS = :4, MODIFIED_BY = :5, MODIFIED_DT = :6`,
      fieldIndex = null,
      values = [
        null,
        null,
        null,
        'A',
        shiftRemarks,
        user,
        dateFormat(datetime, "dd-mmm-yy")
      ],
      where = `USER_CD = '${cleanUserId}'`,
      flag = 1;

    var resDt = await Api_Insert(
      pax_id,
      table_name,
      fields,
      fieldIndex,
      values,
      where,
      flag
    );
    resolve(resDt);
  });
};

// ----------------------------------------------------
// ACCOUNT UNLOCK SYSTEM
// ----------------------------------------------------
const unlockUserAccount = async (userId, adminUser, io) => {
  var cleanUserId = userId ? userId.toString().split(' ').join('') : '';
  cleanUserId = cleanUserId.length > 10 ? cleanUserId.slice(-10) : cleanUserId;
  if (!cleanUserId) {
    return { suc: 0, msg: "Invalid User Phone Number" };
  }

  var adminName = adminUser || 'ADMIN';
  var resDt = await unlockUserAccountInDb(cleanUserId, adminName);
  
  if (resDt && resDt.suc > 0) {
    // Send FCM push notification and in-app alert to user's device
    notificationCtrl.sendAccountUnlockedNotification({
      phone_no: cleanUserId,
      admin_user: adminName,
      io: io
    }).catch(err => console.error('[UnlockPush] Error dispatching unlock notification:', err.message));
  }

  return resDt;
};

adminRouter.get('/shift_device', async (req, res) => {
  var id = null;
  var resDt = await AllUserList(id);
  res.render("device/shift_device", {
    req_dt: resDt,
    heading: "Device Shift & Handset Migration",
    sub_heading: "Registered Devices List",
    dateFormat,
    active: 'shift_device'
  });
});

adminRouter.post('/shift_device', async (req, res) => {
  var data = req.body;
  var phone_no = data.user_id;
  var remarks = data.remarks;
  var adminUser = req.session && req.session.user ? req.session.user.USER_NAME : 'ADMIN';

  if (!phone_no) {
    req.session.message = {
      type: "danger",
      message: "Please enter a valid phone number",
    };
    return res.redirect("/admin/shift_device");
  }

  var chk_user = await chkUser(phone_no);
  if (chk_user.suc > 0) {
    var resdt = await shiftDeviceBinding(phone_no, remarks, adminUser);
    if (resdt.suc > 0) {
      req.session.message = {
        type: "success",
        message: `Device binding successfully shifted for ${phone_no}. The member can now log in on their new phone to complete binding.`,
      };
    } else {
      req.session.message = {
        type: "danger",
        message: "Failed to shift device binding. Please try again.",
      };
    }
  } else {
    req.session.message = {
      type: "danger",
      message: `User with phone ${phone_no} does not exist in PURDCS.`,
    };
  }
  res.redirect("/admin/shift_device");
});

const getReqList = (id) => {
  return new Promise(async (resolve, reject) => {
    var pax_id = db_id,
      fields = "a.sl_no, a.req_dt, a.req_cust_id, a.acc_type_id, a.acc_type_name, a.acc_no, a.req_flag, a.frm_dt, a.to_dt, NVL(a.update_flag,'P') update_flag, a.remarks, a.sr_no, a.req_type_name, a.branch_code, a.branch_name, a.exp_completion_dt, a.branch_remarks, a.escalated_flag, a.escalation_reason, a.escalated_to, a.escalated_at, a.closure_confirm_flag, a.closed_at, a.closed_by, a.closure_remarks, a.req_details, a.updated_by, a.updated_at, b.FIRST_NAME, b.EMAIL, b.PHONE",
      table_name = "td_request a, MM_CUSTOMER b",
      where = id > 0 ? `a.REQ_CUST_ID = b.CUST_CD AND a.sl_no = ${id}` : "a.REQ_CUST_ID = b.CUST_CD",
      order = "ORDER BY a.sl_no DESC",
      flag = id > 0 ? 0 : 1;
    var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
    if (resDt.suc == 0 && resDt.msg && (resDt.msg.toString().includes('ORA-00904') || resDt.msg.toString().includes('invalid identifier'))) {
      var fallbackFields = "a.sl_no, a.req_dt, a.req_cust_id, a.acc_type_id, a.acc_type_name, a.acc_no, a.req_flag, a.frm_dt, a.to_dt, NVL(a.update_flag,'P') update_flag, a.remarks, b.FIRST_NAME, b.EMAIL, b.PHONE";
      resDt = await F_Select(pax_id, fallbackFields, table_name, where, order, flag);
    }
    resolve(resDt);
  });
};

adminRouter.get('/request', async (req, res) => {
  var id = null;
  var resDt = await getReqList(id);
  res.render("request/view", {
    req_dt: resDt,
    heading: "Service Requests",
    sub_heading: "Customer Service Requests & Workflows",
    dateFormat,
    active: 'request'
  });
});

adminRouter.get('/request_edit', async (req, res) => {
  var id = req.query.id > 0 ? req.query.id : null;
  var reqDt = null;
  var branchList = [];
  var histList = [];

  if (id > 0) {
    var res_dt = await getReqList(id);
    reqDt = res_dt.suc > 0 ? res_dt.msg : null;

    // Fetch branch list for assignment
    try {
      var brnRes = await F_Select(db_id, "brn_cd, brn_name", "m_branch", null, "ORDER BY brn_name", 1);
      if (brnRes.suc > 0 && Array.isArray(brnRes.msg)) {
        branchList = brnRes.msg;
      }
    } catch (e) {
      console.log("Branch fetch error:", e);
    }

    // Fetch status history audit trail
    try {
      var histRes = await F_Select(db_id, "hist_id, req_sl_no, status, status_desc, remarks, action_by, action_at", "TD_REQUEST_HISTORY", `req_sl_no = ${id}`, "ORDER BY hist_id DESC", 1);
      if (histRes.suc > 0 && Array.isArray(histRes.msg)) {
        histList = histRes.msg;
      }
    } catch (e) {
      console.log("History fetch error:", e);
    }
  }

  res.render("request/edit", {
    req_data: reqDt,
    branches: branchList,
    history: histList,
    heading: "Process Service Request",
    sub_heading: "Review, Assign, Escalate & Resolve Request",
    dateFormat,
    active: 'request'
  });
});

adminRouter.post("/request_edit", async (req, res) => {
  var data = req.body;
  var datetime = dateFormat(new Date(), "yyyy-mm-dd HH:MM:ss"),
    user = (req.session && req.session.user) ? req.session.user.USER_NAME : 'Admin',
    id = data.sl_no;
  var pax_id = db_id;

  var branchCode = data.branch_code || '';
  var branchName = data.branch_name || '';
  var expCompDt = data.exp_completion_dt ? dateFormat(data.exp_completion_dt, "dd-mmm-yy") : null;
  var branchRemarks = data.branch_remarks || '';
  var remarks = data.remarks || '';
  var updateFlag = data.update_flag || 'P';

  // Escalation Option handling
  var isEscalated = data.escalated_flag == 'Y' ? 'Y' : 'N';
  var escalationReason = data.escalation_reason || '';
  var escalatedTo = data.escalated_to || '';
  var escalatedAt = isEscalated == 'Y' ? dateFormat(datetime, "dd-mmm-yy") : null;

  // Closure Confirmation handling
  var isClosureConfirmed = data.closure_confirm_flag == 'Y' ? 'Y' : 'N';
  var closedAt = isClosureConfirmed == 'Y' ? dateFormat(datetime, "dd-mmm-yy") : null;
  var closedBy = isClosureConfirmed == 'Y' ? user : null;
  var closureRemarks = data.closure_remarks || '';

  // Synchronize status
  if (isClosureConfirmed == 'Y') {
    updateFlag = 'C'; // Closed
  } else if (isEscalated == 'Y' && updateFlag != 'R') {
    updateFlag = 'E'; // Escalated
  }

  var table_name = "TD_REQUEST",
    fields = "UPDATE_FLAG = :0, REMARKS = :1, BRANCH_CODE = :2, BRANCH_NAME = :3, EXP_COMPLETION_DT = :4, BRANCH_REMARKS = :5, ESCALATED_FLAG = :6, ESCALATION_REASON = :7, ESCALATED_TO = :8, ESCALATED_AT = :9, CLOSURE_CONFIRM_FLAG = :10, CLOSED_AT = :11, CLOSED_BY = :12, CLOSURE_REMARKS = :13, UPDATED_BY = :14, UPDATED_AT = :15",
    fieldIndex = null,
    values = [
      updateFlag,
      remarks,
      branchCode,
      branchName,
      expCompDt,
      branchRemarks,
      isEscalated,
      escalationReason,
      escalatedTo,
      escalatedAt,
      isClosureConfirmed,
      closedAt,
      closedBy,
      closureRemarks,
      user,
      dateFormat(datetime, "dd-mmm-yy")
    ],
    where = `SL_NO = ${id}`,
    flag = 1;

  var resDt = await Api_Insert(
    pax_id,
    table_name,
    fields,
    fieldIndex,
    values,
    where,
    flag
  );

  // Fallback if database has not yet run the ALTER script
  if (resDt.suc == 0 && resDt.msg && (resDt.msg.toString().includes('ORA-00904') || resDt.msg.toString().includes('invalid identifier'))) {
    var legacyFields = "UPDATE_FLAG = :0, REMARKS = :1, UPDATED_BY = :2, UPDATED_AT = :3";
    var legacyValues = [
      updateFlag,
      remarks,
      user,
      dateFormat(datetime, "dd-mmm-yy"),
    ];
    resDt = await Api_Insert(
      pax_id,
      table_name,
      legacyFields,
      null,
      legacyValues,
      where,
      1
    );
  }

  if (resDt.suc > 0) {
    // Insert Complete Status History Record
    try {
      var statusLabels = {
        'P': 'Pending Review',
        'W': 'In-Progress / Under Review',
        'A': 'Approved / Resolved',
        'R': 'Rejected',
        'E': 'Escalated to Higher Authority',
        'C': 'Closed & Confirmed'
      };
      var histFields = "HIST_ID, REQ_SL_NO, STATUS, STATUS_DESC, REMARKS, ACTION_BY, ACTION_AT";
      var histIndex = "((SELECT Nvl(MAX(HIST_ID),0)+1 FROM TD_REQUEST_HISTORY), :0, :1, :2, :3, :4, SYSDATE)";
      var histValues = [
        id,
        updateFlag,
        statusLabels[updateFlag] || `Status set to ${updateFlag}`,
        branchRemarks || remarks || closureRemarks || escalationReason || 'Status updated by branch officer',
        user
      ];
      await Api_Insert(pax_id, "TD_REQUEST_HISTORY", histFields, histIndex, histValues, null, 0);
    } catch (histErr) {
      console.log("History logging notice:", histErr);
    }

    req.session.message = {
      type: "success",
      message: `Service Request #${id} updated successfully`,
    };
    res.redirect("/admin/request");
  } else {
    req.session.message = {
      type: "danger",
      message: "Data Not Updated: " + (resDt.msg || 'Database error'),
    };
    res.redirect("/admin/request_edit?id=" + id);
  }
});

adminRouter.get('/logout', async (req, res) => {
  req.session.destroy(() => {
    res.redirect('/admin/login');
  });
})

const getFeedBack = (id) => {
  return new Promise(async (resolve, reject) => {
    var pax_id = db_id,
      fields = "sl_no, rating, remarks, created_by, created_at",
      table_name = "td_feedback",
      where = id > 0 ? `sl_no =${id}` : "",
      order = null,
      flag = id > 0 ? 0 : 1;
    var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
    resolve(resDt);
  });
}

adminRouter.get('/feedback', async (req, res) => {
  var id = null;
  var resDt = await getFeedBack(id);
  res.render("feedback/view", {
    req_dt: resDt,
    heading: "Feedback",
    sub_heading: "Feedback List",
    dateFormat,
    active: 'feedback'
  });
})

const AllUserList = (id) => {
  return new Promise(async (resolve, reject) => {
    var pax_id = db_id,
      fields = "user_cd, cust_cd, last_login, user_name, active_status, device_id, device_type, terms_accepted",
      table_name = "md_user",
      where = id > 0 ? `user_cd =${id}` : "user_type != 'A'",
      order = null,
      flag = id > 0 ? 0 : 1;
    var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
    resolve(resDt);
  });
}

adminRouter.get('/user_list', async (req, res) => {
  var id = null;
  var resDt = await AllUserList(id);
  res.render("user/user_list", {
    req_dt: resDt,
    heading: "Registered User List",
    sub_heading: "User List",
    dateFormat,
    active: 'user_list'
  });
})

adminRouter.get('/user_delete', async (req, res) => {
  var id = req.query.id;
  var resDt = await F_Delete(db_id, 'md_user', `user_cd = '${id}'`);
  if (resDt.suc > 0) {
    req.session.message = {
      type: "success",
      message: "Successfully Deleted",
    };
    res.redirect("/admin/user_list");
  } else {
    req.session.message = {
      type: "danger",
      message: "Please try again later!!",
    };
    res.redirect("/admin/user_list");
  }
})

adminRouter.get('/reset_device', async (req, res) => {
  var id = req.query.id;
  if (!id) {
    req.session.message = {
      type: "danger",
      message: "User ID is required",
    };
    return res.redirect("/admin/user_list");
  }
  var user = req.session && req.session.user ? req.session.user.USER_NAME : 'ADMIN';
  var resDt = await shiftDeviceBinding(id, 'Device binding reset from user list', user);
  if (resDt.suc > 0) {
    req.session.message = {
      type: "success",
      message: "Device binding successfully shifted for " + id + ". The user can now bind their new phone on next login.",
    };
  } else {
    req.session.message = {
      type: "danger",
      message: "Failed to shift device binding",
    };
  }
  res.redirect("/admin/user_list");
});

adminRouter.get('/unlock_user', async (req, res) => {
  var id = req.query.id;
  if (!id) {
    req.session.message = {
      type: "danger",
      message: "User ID is required",
    };
    return res.redirect("/admin/user_list");
  }
  var user = req.session && req.session.user ? req.session.user.USER_NAME : 'ADMIN';
  var resDt = await unlockUserAccount(id, user, req.io);
  if (resDt.suc > 0) {
    req.session.message = {
      type: "success",
      message: "Account for " + id + " has been successfully unlocked. Failed attempts have been reset and notification sent.",
    };
  } else {
    req.session.message = {
      type: "danger",
      message: "Failed to unlock account: " + (resDt.msg || "Unknown error"),
    };
  }
  res.redirect("/admin/user_list");
});

adminRouter.post('/unlock_user', async (req, res) => {
  var id = req.body.user_id;
  if (!id) {
    return res.json({ suc: 0, msg: "User ID is required" });
  }
  var user = req.session && req.session.user ? req.session.user.USER_NAME : 'ADMIN';
  var resDt = await unlockUserAccount(id, user, req.io);
  return res.json(resDt);
});

module.exports = { adminRouter, shiftDeviceBinding, unlockUserAccount };
