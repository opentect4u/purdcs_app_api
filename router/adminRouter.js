const { F_Select, Api_Insert, SendNotification, F_Delete } = require("../controller/masterController");
const notificationCtrl = require("../controller/notificationController");
const { chkUser, resetFailedAttempts, unlockUserAccountInDb } = require("./appApiRouter");

const express = require("express"),
  adminRouter = express.Router(),
  dateFormat = require("dateformat"),
  bcrypt = require("bcrypt");

const request = require('request');

var db_id = 5;

// Escape a value for use inside a single-quoted SQL literal
const sqlEsc = (v) => String(v == null ? '' : v).replace(/'/g, "''");

// Pages a branch user (type 'B') may open; everything else is admin-only
const BRANCH_USER_PATHS = ["/login", "/logout", "/dashboard", "/branch_dashboard_data", "/request", "/request_edit", "/reset_mpin", "/shift_device",
  "/feedback", "/user_list", "/reset_device", "/unlock_user", "/profile", "/change_pass"];

// App users (MD_USER type 'U') belong to a branch through MM_CUSTOMER.BRN_CD (MD_USER.CUST_CD = MM_CUSTOMER.CUST_CD).
// SQL condition (aliases u = md_user, c = mm_customer) limiting rows to a branch user's own branch.
const branchScopeSql = (access) => `u.cust_cd = c.cust_cd AND c.brn_cd = '${sqlEsc(access.branchCode)}'`;

// May the logged-in user act on this app user? Admins: always. Branch users: only customers of their branch.
const userInScope = async (userId, access) => {
  if (!access || access.allBranches) return true;
  var raw = (userId || '').toString().split(' ').join('');
  if (!raw) return false;
  var ids = [raw, raw.length > 10 ? raw.slice(-10) : raw].map(v => `'${sqlEsc(v)}'`).join(',');
  var r = await F_Select(db_id, "u.user_cd", "md_user u, mm_customer c",
    `u.user_type = 'U' AND u.user_cd IN (${ids}) AND ${branchScopeSql(access)}`, null, 0);
  return r.suc > 0;
};

adminRouter.use((req, res, next) => {
  var url = req.path;
  var user = req.session.user;
  if (url == "/login") return next();
  if (!user) return res.redirect("/admin/login");

  // Privileges were resolved at login and live in the session (see POST /login)
  var access = req.session.access;
  if (!access) return req.session.destroy(() => res.redirect("/admin/login"));
  res.locals.access = access;
  res.locals.sessionUser = user;
  if (access.userType == 'B' && !BRANCH_USER_PATHS.includes(url)) {
    return res.redirect("/admin/dashboard");
  }
  next();
});

adminRouter.get('/', (req, res) => {
  res.redirect("/admin/login");
})

adminRouter.get("/dashboard", (req, res) => {
  var access = req.session.access;
  if (access && !access.allBranches) {
    return res.render("dashboard/branch", { active: 'dashboard', branchName: access.branchName, branchCode: access.branchCode });
  }
  res.render("dashboard/view", { active: 'dashboard' });
});

// BRANCH DASHBOARD DATA (JSON), limited to the logged-in branch user's branch. Widgets fail independently (null).
adminRouter.get("/branch_dashboard_data", async (req, res) => {
  var access = req.session.access;
  if (!access || access.allBranches) return res.status(403).send({ suc: 0, msg: "Branch users only" });
  var brn = sqlEsc(access.branchCode);
  var q = async (fields, table_name, where, order, flag) => {
    const r = await F_Select(db_id, fields, table_name, where, order, flag);
    return r.suc > 0 ? r.msg : null;
  };
  var scope = branchScopeSql(access);          // u = md_user, c = mm_customer
  var reqWhere = `branch_code = '${brn}'`;     // td_request rows assigned to this branch
  var uTbl = "md_user u, mm_customer c";
  var uWhere = `u.user_type = 'U' AND ${scope}`;
  const [customers, users, devices, reqSummary, reqByStatus, reqByType, reqTrend, loginTrend, feedback, ratings, recentReq, recentFeedback] = await Promise.all([
    q("COUNT(*) total, NVL(SUM(CASE WHEN app_flag = 'Y' THEN 1 ELSE 0 END),0) app_users", "mm_customer", `brn_cd = '${brn}'`, null, 0),
    q("COUNT(*) total, NVL(SUM(CASE WHEN SUBSTR(u.last_login,1,10) = TO_CHAR(SYSDATE,'YYYY-MM-DD') THEN 1 ELSE 0 END),0) today, NVL(SUM(CASE WHEN SUBSTR(u.last_login,1,10) >= TO_CHAR(SYSDATE-6,'YYYY-MM-DD') THEN 1 ELSE 0 END),0) week, NVL(SUM(CASE WHEN SUBSTR(u.last_login,1,10) >= TO_CHAR(SYSDATE-29,'YYYY-MM-DD') THEN 1 ELSE 0 END),0) month, NVL(SUM(CASE WHEN u.active_status = 'L' THEN 1 ELSE 0 END),0) locked, NVL(SUM(CASE WHEN u.device_id IS NULL THEN 1 ELSE 0 END),0) no_device",
      uTbl, uWhere, null, 0),
    q("NVL(u.device_type,'Unknown') device_type, COUNT(*) cnt", uTbl, uWhere, "GROUP BY NVL(u.device_type,'Unknown')", 1),
    q("COUNT(*) total, NVL(SUM(CASE WHEN NVL(update_flag,'P') = 'P' THEN 1 ELSE 0 END),0) pending, NVL(SUM(CASE WHEN update_flag = 'W' THEN 1 ELSE 0 END),0) in_progress, NVL(SUM(CASE WHEN update_flag = 'E' OR escalated_flag = 'Y' THEN 1 ELSE 0 END),0) escalated, NVL(SUM(CASE WHEN NVL(update_flag,'P') NOT IN ('A','R','C') AND exp_completion_dt < TRUNC(SYSDATE) THEN 1 ELSE 0 END),0) overdue",
      "td_request", reqWhere, null, 0),
    q("NVL(update_flag,'P') status, COUNT(*) cnt", "td_request", reqWhere, "GROUP BY NVL(update_flag,'P')", 1),
    q("NVL(req_type_name, acc_type_name) req_type, COUNT(*) cnt", "td_request", reqWhere, "GROUP BY NVL(req_type_name, acc_type_name)", 1),
    q("TO_CHAR(TRUNC(req_dt),'YYYY-MM-DD') dt, COUNT(*) cnt", "td_request", `${reqWhere} AND req_dt >= TRUNC(SYSDATE)-13`, "GROUP BY TRUNC(req_dt)", 1),
    q("SUBSTR(u.last_login,1,10) dt, COUNT(*) cnt", uTbl, `${uWhere} AND SUBSTR(u.last_login,1,10) >= TO_CHAR(SYSDATE-13,'YYYY-MM-DD')`, "GROUP BY SUBSTR(u.last_login,1,10)", 1),
    q("COUNT(*) total, ROUND(NVL(AVG(rating),0),2) avg_rating", "td_feedback", `created_by IN (SELECT u.user_cd FROM ${uTbl} WHERE ${uWhere})`, null, 0),
    q("rating, COUNT(*) cnt", "td_feedback", `created_by IN (SELECT u.user_cd FROM ${uTbl} WHERE ${uWhere})`, "GROUP BY rating ORDER BY rating", 1),
    q("*", `(SELECT a.sl_no, a.req_dt, NVL(a.req_type_name, a.acc_type_name) req_type, a.acc_no, NVL(a.update_flag,'P') update_flag, b.cust_name, b.phone FROM td_request a, mm_customer b WHERE a.req_cust_id = b.cust_cd AND a.branch_code = '${brn}' ORDER BY a.sl_no DESC)`, "ROWNUM <= 8", null, 1),
    q("*", `(SELECT sl_no, rating, remarks, created_by, created_at FROM td_feedback WHERE created_by IN (SELECT u.user_cd FROM ${uTbl} WHERE ${uWhere}) ORDER BY sl_no DESC)`, "ROWNUM <= 5", null, 1),
  ]);
  res.send({ customers, users, devices, reqSummary, reqByStatus, reqByType, reqTrend, loginTrend, feedback, ratings, recentReq, recentFeedback });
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
      "md_user", "user_type NOT IN ('A','B')", null, 0),
    q("COUNT(*) total, NVL(SUM(CASE WHEN app_flag = 'Y' THEN 1 ELSE 0 END),0) app_users", "mm_customer", null, null, 0),
    q("req_flag, COUNT(*) cnt", "td_request", null, "GROUP BY req_flag", 1),
    q("NVL(update_flag,'P') status, COUNT(*) cnt", "td_request", null, "GROUP BY NVL(update_flag,'P')", 1),
    q("TO_CHAR(TRUNC(req_dt),'YYYY-MM-DD') dt, COUNT(*) cnt", "td_request", "req_dt >= TRUNC(SYSDATE)-13", "GROUP BY TRUNC(req_dt)", 1),
    q("SUBSTR(last_login,1,10) dt, COUNT(*) cnt", "md_user", "user_type NOT IN ('A','B') AND SUBSTR(last_login,1,10) >= TO_CHAR(SYSDATE-13,'YYYY-MM-DD')", "GROUP BY SUBSTR(last_login,1,10)", 1),
    q("NVL(device_type,'Unknown') device_type, COUNT(*) cnt", "md_user", "user_type NOT IN ('A','B')", "GROUP BY NVL(device_type,'Unknown')", 1),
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
  var userId = sqlEsc(data.user_id);
  var pax_id = db_id,
    fields = "user_cd, last_login, mpin, active_status, user_name, user_type",
    table_name = "md_user",
    where = `user_cd ='${userId}' AND USER_TYPE IN ('A','B')`,
    order = null,
    flag = 0;
  var failMsg = {
    type: "warning",
    message: "Please check your user-id or password",
  };
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
  if (resDt.suc > 0 && await bcrypt.compare(data.password, resDt.msg["MPIN"])) {
    var user = resDt.msg;
    var access = null;

    // Resolve privileges once at login: admin -> all branches, branch user -> single branch
    var mapRes = await F_Select(pax_id, "user_type, all_branch_flag, brn_cd, active_flag", "md_user_branch", `user_cd = '${userId}'`, null, 0);
    var map = mapRes.suc > 0 ? mapRes.msg : null;

    if (user["USER_TYPE"] == 'A') {
      // Admins without a mapping row (e.g. table not yet populated) keep full access
      if (map && map["ACTIVE_FLAG"] == 'N') {
        req.session.message = { type: "warning", message: "Your access has been revoked. Contact the administrator." };
        return res.redirect("/admin/login");
      }
      access = { userType: 'A', allBranches: true, branchCode: null, branchName: null };
    } else {
      // Branch user must be active and mapped to exactly one branch
      if ((user["ACTIVE_STATUS"] || 'A') != 'A' || !map || map["ACTIVE_FLAG"] != 'Y' || map["USER_TYPE"] != 'B' || !map["BRN_CD"]) {
        req.session.message = { type: "warning", message: "Your account is inactive or no branch is assigned. Contact the administrator." };
        return res.redirect("/admin/login");
      }
      var brnRes = await F_Select(pax_id, "brn_name", "m_branch", `brn_cd = '${sqlEsc(map["BRN_CD"])}'`, null, 0);
      access = {
        userType: 'B',
        allBranches: false,
        branchCode: String(map["BRN_CD"]),
        branchName: brnRes.suc > 0 ? brnRes.msg["BRN_NAME"] : String(map["BRN_CD"]),
      };
    }

    delete user["MPIN"];
    req.session.user = user;
    req.session.access = access;
    res.redirect("/admin/dashboard");
  } else {
    req.session.message = failMsg;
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
  if (chk_user.suc > 0 && !(await userInScope(phone_no, req.session.access))) {
    chk_user = { suc: 0 }; // branch user: customer of another branch is treated as not found
  }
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
  var resDt = await AllUserList(id, req.session.access);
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
  if (chk_user.suc > 0 && !(await userInScope(phone_no, req.session.access))) {
    chk_user = { suc: 0 }; // branch user: customer of another branch is treated as not found
  }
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

const getReqList = (id, access) => {
  return new Promise(async (resolve, reject) => {
    var pax_id = db_id,
      fields = "a.sl_no, a.req_dt, a.req_cust_id, a.acc_type_id, a.acc_type_name, a.acc_no, a.req_flag, a.frm_dt, a.to_dt, NVL(a.update_flag,'P') update_flag, a.remarks, a.sr_no, a.req_type_name, a.branch_code, a.branch_name, a.exp_completion_dt, a.branch_remarks, a.escalated_flag, a.escalation_reason, a.escalated_to, a.escalated_at, a.closure_confirm_flag, a.closed_at, a.closed_by, a.closure_remarks, a.req_details, a.updated_by, a.updated_at, b.FIRST_NAME, b.EMAIL, b.PHONE",
      table_name = "td_request a, MM_CUSTOMER b",
      where = (id > 0 ? `a.REQ_CUST_ID = b.CUST_CD AND a.sl_no = ${parseInt(id, 10)}` : "a.REQ_CUST_ID = b.CUST_CD")
        // Branch users only see requests assigned to their branch
        + ((access && !access.allBranches) ? ` AND a.branch_code = '${sqlEsc(access.branchCode)}'` : ""),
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
  var resDt = await getReqList(id, req.session.access);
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
    var res_dt = await getReqList(id, req.session.access);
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

  var access = req.session.access;
  var branchCode = data.branch_code || '';
  var branchName = data.branch_name || '';
  if (access && !access.allBranches) {
    // Branch user: request must belong to their branch, and the assignment cannot be changed
    var ownRes = await getReqList(id, access);
    if (ownRes.suc <= 0) {
      req.session.message = { type: "danger", message: "You are not allowed to update this request." };
      return res.redirect("/admin/request");
    }
    branchCode = access.branchCode;
    branchName = access.branchName;
  }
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

const getFeedBack = (id, access) => {
  return new Promise(async (resolve, reject) => {
    var pax_id = db_id,
      fields = "sl_no, rating, remarks, created_by, created_at",
      table_name = "td_feedback",
      where = id > 0 ? `sl_no =${id}` : "",
      order = null,
      flag = id > 0 ? 0 : 1;
    if (access && !access.allBranches) {
      // TD_FEEDBACK.CREATED_BY holds the app user's USER_CD; keep only customers of this branch
      var scope = `created_by IN (SELECT u.user_cd FROM md_user u, mm_customer c WHERE u.user_type = 'U' AND ${branchScopeSql(access)})`;
      where = where ? `${where} AND ${scope}` : scope;
    }
    var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
    resolve(resDt);
  });
}

adminRouter.get('/feedback', async (req, res) => {
  var id = null;
  var resDt = await getFeedBack(id, req.session.access);
  res.render("feedback/view", {
    req_dt: resDt,
    heading: "Feedback",
    sub_heading: "Feedback List",
    dateFormat,
    active: 'feedback'
  });
})

const AllUserList = (id, access) => {
  return new Promise(async (resolve, reject) => {
    var pax_id = db_id,
      fields = "u.user_cd, u.cust_cd, u.last_login, u.user_name, u.active_status, u.device_id, u.device_type, u.terms_accepted",
      isBranch = access && !access.allBranches,
      table_name = isBranch ? "md_user u, mm_customer c" : "md_user u",
      where = (id > 0 ? `u.user_cd =${id}` : "u.user_type NOT IN ('A','B')")
        + (isBranch ? ` AND u.user_type = 'U' AND ${branchScopeSql(access)}` : ""),
      order = null,
      flag = id > 0 ? 0 : 1;
    var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
    resolve(resDt);
  });
}

adminRouter.get('/user_list', async (req, res) => {
  var id = null;
  var resDt = await AllUserList(id, req.session.access);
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
  if (!(await userInScope(id, req.session.access))) {
    req.session.message = { type: "danger", message: "You are not allowed to manage this user." };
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
  if (!(await userInScope(id, req.session.access))) {
    req.session.message = { type: "danger", message: "You are not allowed to manage this user." };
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
  if (!(await userInScope(id, req.session.access))) {
    return res.json({ suc: 0, msg: "You are not allowed to manage this user." });
  }
  var user = req.session && req.session.user ? req.session.user.USER_NAME : 'ADMIN';
  var resDt = await unlockUserAccount(id, user, req.io);
  return res.json(resDt);
});


// ---------------------------------------------------------------------------
// BRANCH USER MANAGEMENT (admin only: userType 'A'; branch users are redirected away by the guard)
// A branch user = MD_USER row (USER_TYPE 'B') + MD_USER_BRANCH row (single branch)
// ---------------------------------------------------------------------------
const getBranchUsers = async (id) => {
  var where = "u.user_type = 'B' AND u.user_cd = m.user_cd(+) AND m.brn_cd = b.brn_cd(+)";
  if (id) where += ` AND u.user_cd = '${sqlEsc(id)}'`;
  return F_Select(db_id,
    "u.user_cd, u.user_name, u.active_status, u.last_login, m.brn_cd, b.brn_name, m.active_flag",
    "md_user u, md_user_branch m, m_branch b", where, "ORDER BY u.user_cd", id ? 0 : 1);
};

const getAllBranches = async () => {
  var r = await F_Select(db_id, "brn_cd, brn_name", "m_branch", null, "ORDER BY brn_name", 1);
  return r.suc > 0 ? r.msg : [];
};

adminRouter.get('/branch_user', async (req, res) => {
  var resDt = await getBranchUsers(null);
  res.render("branch_user/view", {
    req_dt: resDt,
    heading: "Branch Users",
    sub_heading: "Branch User List",
    dateFormat,
    active: 'branch_user'
  });
});

adminRouter.get('/branch_user_edit', async (req, res) => {
  var id = (req.query.id || '').toString().trim();
  var userDt = null;
  if (id) {
    var r = await getBranchUsers(id);
    if (r.suc <= 0) {
      req.session.message = { type: "danger", message: "Branch user not found." };
      return res.redirect("/admin/branch_user");
    }
    userDt = r.msg;
  }
  res.render("branch_user/edit", {
    user_data: userDt,
    branches: await getAllBranches(),
    heading: "Branch Users",
    sub_heading: id ? "Edit Branch User" : "Add Branch User",
    active: 'branch_user'
  });
});

adminRouter.post('/branch_user_edit', async (req, res) => {
  var data = req.body;
  var isEdit = data.is_edit == '1';
  var userCd = (data.user_cd || '').toString().trim();
  var userName = (data.user_name || '').toString().trim();
  var brnCd = (data.brn_cd || '').toString().trim();
  var status = data.active_status == 'D' ? 'D' : 'A';
  var password = (data.password || '').toString();
  var by = (req.session.user && req.session.user.USER_NAME) ? req.session.user.USER_NAME : 'ADMIN';
  var back = "/admin/branch_user_edit" + (isEdit ? "?id=" + encodeURIComponent(userCd) : "");
  var fail = (msg) => { req.session.message = { type: "danger", message: msg }; return res.redirect(back); };

  if (!/^[A-Za-z0-9_.-]{3,20}$/.test(userCd)) return fail("User ID must be 3-20 characters (letters, digits, . _ -).");
  if (!userName) return fail("Please enter the user name.");
  if (!isEdit && password.length < 6) return fail("Password must be at least 6 characters.");
  if (isEdit && password && password.length < 6) return fail("New password must be at least 6 characters.");

  var brnRes = await F_Select(db_id, "brn_cd, brn_name", "m_branch", `brn_cd = '${sqlEsc(brnCd)}'`, null, 0);
  if (!brnCd || brnRes.suc <= 0) return fail("Please select a valid branch.");

  var activeFlag = status == 'A' ? 'Y' : 'N';
  var existing = await F_Select(db_id, "user_type", "md_user", `user_cd = '${sqlEsc(userCd)}'`, null, 0);

  if (!isEdit) {
    if (existing.suc > 0) return fail(`User ID ${userCd} already exists.`);
    var hash = await bcrypt.hash(password, 10);
    var ins = await Api_Insert(db_id, "MD_USER", "USER_CD, MPIN, ACTIVE_STATUS, CREATED_BY, CREATED_DT, USER_NAME, USER_TYPE",
      "(:0, :1, :2, :3, SYSDATE, :4, 'B')", [userCd, hash, status, by, userName], null, 0);
    if (ins.suc <= 0) return fail("Could not create user: " + ins.msg);
    var map = await Api_Insert(db_id, "MD_USER_BRANCH", "USER_CD, USER_TYPE, ALL_BRANCH_FLAG, BRN_CD, ACTIVE_FLAG, CREATED_BY, CREATED_DT",
      "(:0, 'B', 'N', :1, :2, :3, SYSDATE)", [userCd, brnCd, activeFlag, by], null, 0);
    if (map.suc <= 0) {
      await F_Delete(db_id, "md_user", `user_cd = '${sqlEsc(userCd)}' AND user_type = 'B'`); // roll back the half-created user
      return fail("Could not assign branch: " + map.msg);
    }
    req.session.message = { type: "success", message: `Branch user ${userCd} created.` };
    return res.redirect("/admin/branch_user");
  }

  // Edit: only existing branch users can be changed here
  if (existing.suc <= 0 || existing.msg["USER_TYPE"] != 'B') return fail("Branch user not found.");
  var uFields = "USER_NAME = :0, ACTIVE_STATUS = :1, MODIFIED_BY = :2, MODIFIED_DT = SYSDATE";
  var uVals = [userName, status, by];
  if (password) {
    uFields += ", MPIN = :3";
    uVals.push(await bcrypt.hash(password, 10));
  }
  var upd = await Api_Insert(db_id, "MD_USER", uFields, null, uVals, `USER_CD = '${sqlEsc(userCd)}' AND USER_TYPE = 'B'`, 1);
  if (upd.suc <= 0) return fail("Could not update user: " + upd.msg);

  var hasMap = await F_Select(db_id, "user_cd", "md_user_branch", `user_cd = '${sqlEsc(userCd)}'`, null, 0);
  var mres = hasMap.suc > 0
    ? await Api_Insert(db_id, "MD_USER_BRANCH", "USER_TYPE = 'B', ALL_BRANCH_FLAG = 'N', BRN_CD = :0, ACTIVE_FLAG = :1, MODIFIED_BY = :2, MODIFIED_DT = SYSDATE",
        null, [brnCd, activeFlag, by], `USER_CD = '${sqlEsc(userCd)}'`, 1)
    : await Api_Insert(db_id, "MD_USER_BRANCH", "USER_CD, USER_TYPE, ALL_BRANCH_FLAG, BRN_CD, ACTIVE_FLAG, CREATED_BY, CREATED_DT",
        "(:0, 'B', 'N', :1, :2, :3, SYSDATE)", [userCd, brnCd, activeFlag, by], null, 0);
  if (mres.suc <= 0) return fail("Could not update branch assignment: " + mres.msg);

  req.session.message = { type: "success", message: `Branch user ${userCd} updated.` };
  res.redirect("/admin/branch_user");
});

adminRouter.get('/branch_user_delete', async (req, res) => {
  var id = sqlEsc((req.query.id || '').toString().trim());
  // Only type 'B' rows can be removed here, never admins or app users
  var u = await F_Delete(db_id, "md_user", `user_cd = '${id}' AND user_type = 'B'`);
  if (u.suc > 0) {
    await F_Delete(db_id, "md_user_branch", `user_cd = '${id}' AND user_type = 'B'`);
    req.session.message = { type: "success", message: "Branch user deleted." };
  } else {
    req.session.message = { type: "danger", message: "Branch user could not be deleted." };
  }
  res.redirect("/admin/branch_user");
});

// ---------------------------------------------------------------------------
// OWN PROFILE & PASSWORD (any logged-in admin-panel user: A or B)
// ---------------------------------------------------------------------------
const getOwnUser = (req) =>
  F_Select(db_id, "user_cd, user_name, user_type, active_status, last_login, created_dt, mpin", "md_user",
    `user_cd = '${sqlEsc(req.session.user["USER_CD"] || req.session.user["user_cd"])}' AND user_type = '${sqlEsc(req.session.access.userType)}'`, null, 0);

adminRouter.get('/profile', async (req, res) => {
  var r = await getOwnUser(req);
  if (r.suc <= 0) {
    req.session.message = { type: "danger", message: "Could not load your profile." };
    return res.redirect("/admin/dashboard");
  }
  delete r.msg["MPIN"];
  res.render("profile/profile", {
    profile: r.msg,
    heading: "My Profile",
    dateFormat,
    active: 'profile'
  });
});

adminRouter.post('/profile', async (req, res) => {
  var name = (req.body.user_name || '').toString().trim();
  if (!name) {
    req.session.message = { type: "danger", message: "Name cannot be empty." };
    return res.redirect("/admin/profile");
  }
  var uid = req.session.user["USER_CD"];
  var upd = await Api_Insert(db_id, "MD_USER", "USER_NAME = :0, MODIFIED_BY = :1, MODIFIED_DT = SYSDATE", null,
    [name, uid], `USER_CD = '${sqlEsc(uid)}' AND USER_TYPE = '${sqlEsc(req.session.access.userType)}'`, 1);
  if (upd.suc > 0) {
    req.session.user["USER_NAME"] = name;
    req.session.message = { type: "success", message: "Profile updated." };
  } else {
    req.session.message = { type: "danger", message: "Could not update profile: " + upd.msg };
  }
  res.redirect("/admin/profile");
});

adminRouter.get('/change_pass', (req, res) => {
  res.render("profile/change_pass", { heading: "Change Password", active: 'change_pass' });
});

adminRouter.post('/change_pass', async (req, res) => {
  var cur = (req.body.current_password || '').toString();
  var np = (req.body.new_password || '').toString();
  var cp = (req.body.confirm_password || '').toString();
  var fail = (msg) => { req.session.message = { type: "danger", message: msg }; return res.redirect("/admin/change_pass"); };

  if (np.length < 6) return fail("New password must be at least 6 characters.");
  if (np !== cp) return fail("New password and confirmation do not match.");
  if (np === cur) return fail("New password must be different from the current one.");

  var r = await getOwnUser(req);
  if (r.suc <= 0 || !(await bcrypt.compare(cur, r.msg["MPIN"]))) return fail("Current password is incorrect.");

  var uid = req.session.user["USER_CD"];
  var upd = await Api_Insert(db_id, "MD_USER", "MPIN = :0, MODIFIED_BY = :1, MODIFIED_DT = SYSDATE", null,
    [await bcrypt.hash(np, 10), uid], `USER_CD = '${sqlEsc(uid)}' AND USER_TYPE = '${sqlEsc(req.session.access.userType)}'`, 1);
  if (upd.suc <= 0) return fail("Could not change password: " + upd.msg);
  req.session.message = { type: "success", message: "Password changed successfully." };
  res.redirect("/admin/change_pass");
});

module.exports = { adminRouter, shiftDeviceBinding, unlockUserAccount };
