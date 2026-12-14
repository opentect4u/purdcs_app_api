const crypto = require('crypto');
const express = require('express'),
  appApiRouter = express.Router(),
  dateFormat = require('dateformat'),
  bcrypt = require("bcrypt"),
  fs = require('fs'),
  upload = require('express-fileupload');

const request = require('request');

appApiRouter.use(upload());

var db_id = 5;

const { F_Select, Api_Insert, RunProcedure } = require('../controller/masterController');
const notificationCtrl = require('../controller/notificationController');

// ============================================================================
// SECURITY & ACCOUNT LOCK SYSTEM
// Configurable failed attempts threshold before account lock (e.g. 5 attempts)
// Allows warnings: e.g. after trying a couple times, "You have 3 attempts left..."
// ============================================================================
const MAX_LOGIN_ATTEMPTS = 5;

// In-memory failed attempts cache: Map<phone_no, { count: number, lastAttempt: Date, lockedDeviceId: string }>
// Provides instantaneous counting & fallback if DB column FAILED_ATTEMPTS is not yet migrated
const failedLoginAttempts = new Map();

const getFailedAttempts = (userId) => {
  const clean = userId ? userId.toString().trim() : '';
  const record = failedLoginAttempts.get(clean);
  return record ? record.count : 0;
};

const recordFailedAttempt = (userId, deviceId) => {
  const clean = userId ? userId.toString().trim() : '';
  const current = getFailedAttempts(clean);
  const nextCount = current + 1;
  failedLoginAttempts.set(clean, {
    count: nextCount,
    lastAttempt: new Date(),
    lockedDeviceId: deviceId || null
  });
  return nextCount;
};

const resetFailedAttempts = (userId) => {
  const clean = userId ? userId.toString().trim() : '';
  failedLoginAttempts.delete(clean);
  resetFailedAttemptsInDb(clean).catch(() => {});
};

const lockUserAccountInDb = async (userId, deviceId) => {
  const clean = userId ? userId.toString().trim() : '';
  const datetime = dateFormat(new Date(), "yyyy-mm-dd HH:MM:ss");
  const remarks = `Locked: Exceeded ${MAX_LOGIN_ATTEMPTS} failed attempts on device ${deviceId || 'unknown'}`;
  const pax_id = db_id;

  // 1. First try updating with FAILED_ATTEMPTS column if user has migrated it
  try {
    const fieldsWithCol = `ACTIVE_STATUS = :0, FAILED_ATTEMPTS = :1, RESET_REMARKS = :2, MODIFIED_BY = :3, MODIFIED_DT = :4`;
    const valuesWithCol = ['L', MAX_LOGIN_ATTEMPTS, remarks, 'SECURITY_SYSTEM', dateFormat(datetime, "dd-mmm-yy")];
    const res = await Api_Insert(pax_id, "MD_USER", fieldsWithCol, null, valuesWithCol, `USER_CD = '${clean}'`, 1);
    if (res && res.suc > 0) return res;
  } catch (err) {}

  // 2. Base update using existing columns in MD_USER
  const fieldsBase = `ACTIVE_STATUS = :0, RESET_REMARKS = :1, MODIFIED_BY = :2, MODIFIED_DT = :3`;
  const valuesBase = ['L', remarks, 'SECURITY_SYSTEM', dateFormat(datetime, "dd-mmm-yy")];
  return await Api_Insert(pax_id, "MD_USER", fieldsBase, null, valuesBase, `USER_CD = '${clean}'`, 1);
};

const updateFailedAttemptsInDb = async (userId, count) => {
  const clean = userId ? userId.toString().trim() : '';
  const datetime = dateFormat(new Date(), "yyyy-mm-dd HH:MM:ss");
  const pax_id = db_id;
  try {
    const fields = `FAILED_ATTEMPTS = :0, MODIFIED_BY = :1, MODIFIED_DT = :2`;
    const values = [count, 'FAILED_LOGIN', dateFormat(datetime, "dd-mmm-yy")];
    await Api_Insert(pax_id, "MD_USER", fields, null, values, `USER_CD = '${clean}'`, 1);
  } catch (e) {}
};

const resetFailedAttemptsInDb = async (userId) => {
  const clean = userId ? userId.toString().trim() : '';
  const datetime = dateFormat(new Date(), "yyyy-mm-dd HH:MM:ss");
  const pax_id = db_id;
  try {
    const fields = `FAILED_ATTEMPTS = :0, MODIFIED_BY = :1, MODIFIED_DT = :2`;
    const values = [0, 'LOGIN_SUCCESS', dateFormat(datetime, "dd-mmm-yy")];
    await Api_Insert(pax_id, "MD_USER", fields, null, values, `USER_CD = '${clean}'`, 1);
  } catch (e) {}
};

const unlockUserAccountInDb = async (userId, adminUser) => {
  const clean = userId ? userId.toString().trim() : '';
  const adminName = adminUser || 'ADMIN';
  const datetime = dateFormat(new Date(), "yyyy-mm-dd HH:MM:ss");
  const pax_id = db_id;

  failedLoginAttempts.delete(clean);

  try {
    const fieldsWithCol = `ACTIVE_STATUS = :0, FAILED_ATTEMPTS = :1, RESET_REMARKS = :2, MODIFIED_BY = :3, MODIFIED_DT = :4`;
    const valuesWithCol = ['A', 0, `Account unlocked by ${adminName}`, adminName, dateFormat(datetime, "dd-mmm-yy")];
    const res = await Api_Insert(pax_id, "MD_USER", fieldsWithCol, null, valuesWithCol, `USER_CD = '${clean}'`, 1);
    if (res && res.suc > 0) return res;
  } catch (err) {}

  const fieldsBase = `ACTIVE_STATUS = :0, RESET_REMARKS = :1, MODIFIED_BY = :2, MODIFIED_DT = :3`;
  const valuesBase = ['A', `Account unlocked by ${adminName}`, adminName, dateFormat(datetime, "dd-mmm-yy")];
  return await Api_Insert(pax_id, "MD_USER", fieldsBase, null, valuesBase, `USER_CD = '${clean}'`, 1);
};

appApiRouter.post('/chk_acc', async (req, res) => {
  var data = req.body;
  var phone_no = data.phone_no.split(' ').join('');
  var pax_id = db_id,
    fields = "COUNT(*) chkacc",
    table_name = "MM_CUSTOMER",
    where = `phone = '${phone_no.length > 10 ? phone_no.slice(-10) : phone_no}'`,
    order = null,
    flag = 0;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag)
  // console.log(resDt.msg.CHKACC);
  if (resDt.suc > 0 && resDt.msg.CHKACC == 1) {
    fields = "COUNT(*) chkacc";
    table_name = "MM_CUSTOMER";
    where = `phone = '${phone_no.length > 10 ? phone_no.slice(-10) : phone_no}' AND APP_FLAG ='Y'`;
    order = null;
    flag = 0;
    let dt = await F_Select(pax_id, fields, table_name, where, order, flag)
    resDt = dt
    res.send(resDt);
  } else {
    res.send(resDt);
  }
})

appApiRouter.post('/has_acc', async (req, res) => {
  var data = req.body;
  var phone_no = data.phone_no.split(' ').join('');
  var pax_id = db_id,
    fields = "COUNT(*) HAS_ACC",
    table_name = "MD_USER",
    where = `USER_CD = '${phone_no.length > 10 ? phone_no.slice(-10) : phone_no}'`,
    order = null,
    flag = 0;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag)
  res.send(resDt);
})

appApiRouter.post('/prof_dtls', async (req, res) => {
  var data = req.body;
  var phone_no = data.phone_no.split(' ').join('');
  var pax_id = db_id,
    fields = "cust_cd, phone, initcap(cust_name)cust_name, email, initcap(present_address)present_address, initcap(nominee)nominee",
    table_name = "MM_CUSTOMER",
    where = `phone = '${phone_no.length > 10 ? phone_no.slice(-10) : phone_no}'`,
    order = null,
    flag = 0;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag)
  res.send(resDt);
})

appApiRouter.post('/deposit_type_list', async (req, res) => {
  var data = req.body;
  var cust_cd = data.cust_cd;
  var pax_id = db_id,
    fields = "A.ACC_TYPE_CD, initcap(B.ACC_TYPE_DESC)ACC_TYPE_DESC, A.ACC_NUM, NVL(Decode (A.ACC_TYPE_CD, 1,A.CLR_BAL, 8,A.CLR_BAL, 13,A.CLR_BAL, 6, f_get_rd_prn (A.ACC_NUM,sysdate), 7, A.CLR_BAL, 9, A.CLR_BAL, A.PRN_AMT), 0) Balance",
    table_name = "TM_DEPOSIT A, MM_ACC_TYPE B",
    where = `A.CUST_CD = ${cust_cd} AND nvl(A.ACC_STATUS,'O') <> 'C' AND A.ACC_TYPE_CD = B.ACC_TYPE_CD`,
    order = `Order By A.ACC_TYPE_CD, A.ACC_NUM`,
    flag = 1;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag)
  res.send(resDt);
})

appApiRouter.post('/deposit_tns_dtls', async (req, res) => {
  var data = req.body;
  var acc_num = data.acc_num,
    acc_type = data.acc_type;
  var pax_id = db_id,
    fields = acc_type != 11 ? "ROWNUM as sl_no, trans_dt, trans_cd, initcap(particulars)particulars, trans_type,amount" : `ROWNUM as sl_no, paid_dt trans_dt,'By Collection' particulars, trans_type,paid_amt amount`, //"trans_dt,trans_cd,particulars,trans_type,amount",
    table_name = acc_type != 11 ? `(SELECT TO_CHAR(trans_dt, 'YYYY-MM-DD') trans_dt, trans_cd, particulars, trans_type,amount FROM V_TRANS_DTLS WHERE acc_type_cd = ${acc_type} AND acc_num ='${acc_num}' ORDER BY trans_dt desc, trans_cd)` : `(SELECT TO_CHAR(paid_dt, 'YYYY-MM-DD') paid_dt,trans_type,paid_amt FROM TM_DAILY_DEPOSIT WHERE acc_num ='${acc_num}' and trans_type = 'D' ORDER BY paid_dt desc)`,//"V_TRANS_DTLS",
    where = `ROWNUM<=15`,
    order = null,
    flag = 1;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag)
  console.log(resDt);
  res.send(resDt);
})

appApiRouter.post('/deposit_acc_dtls', async (req, res) => {
  var data = req.body;
  var acc_num = data.acc_num,
    acc_type = data.acc_type;
  // console.log(data)
  var pax_id = db_id,
    // fields = "a.cust_cd, a.oprn_instr_cd, a.constitution_cd, (a.opening_dt+1) opening_dt, a.instl_amt, a.instl_no, (a.mat_dt+1) mat_dt, a.dep_period, a.prn_amt + a.intt_amt, round(a.intt_rt,2) intt_rt, Decode (a.ACC_TYPE_CD, 1, a.CLR_BAL, 6, f_get_rd_prn (a.ACC_NUM,sysdate), 7, a.CLR_BAL, 9, a.CLR_BAL, a. PRN_AMT) Balance , Decode(a.lock_mode,'L','Locked','Unlocked') lock_mode",
    fields = `a.cust_cd, a.oprn_instr_cd, c.oprn_desc, a.constitution_cd, TO_CHAR(a.opening_dt, 'YYYY-MM-DD') AS opening_dt, a.instl_amt, a.instl_no, TO_CHAR(a.mat_dt, 'YYYY-MM-DD') AS mat_dt, a.dep_period, (a.prn_amt + a.intt_amt) AS total_amt, ROUND(a.intt_rt, 2) AS intt_rt, CASE a.ACC_TYPE_CD WHEN 1 THEN a.CLR_BAL WHEN 6 THEN f_get_rd_prn(a.ACC_NUM, SYSDATE) WHEN 7 THEN a.CLR_BAL WHEN 9 THEN a.CLR_BAL ELSE a.PRN_AMT END AS Balance, CASE a.lock_mode WHEN 'L' THEN 'Locked' ELSE 'Unlocked' END AS lock_mode, CASE WHEN a.acc_type_cd IN (2,3,4,5) THEN F_CALCTDINTT_REG(a.acc_type_cd,a.prn_amt,TO_DATE(SYSDATE, 'dd/mm/yyyy'), a.acc_status, ( ADD_MONTHS( a.opening_dt, (TO_NUMBER(REGEXP_SUBSTR(a.dep_period, 'Year=(\\d+)', 1, 1, NULL, 1)) * 12) + TO_NUMBER(REGEXP_SUBSTR(a.dep_period, 'Month=(\\d+)', 1, 1, NULL, 1)) ) + TO_NUMBER(REGEXP_SUBSTR(a.dep_period, 'Day=(\\d+)', 1, 1, NULL, 1)) ) - a.opening_dt, a.intt_rt) WHEN a.acc_type_cd = 6 THEN F_CALCRDINTT_REG(1, '0', a.instl_amt, a.instl_no, a.intt_rt) ELSE 0 END AS mat_intt_amt, CASE WHEN a.acc_type_cd = 1 THEN F_GET_LAST_SBINTT_AMT(a.acc_num, to_date('${dateFormat(new Date(), 'dd/mm/yyyy')}', 'dd/mm/yyyy')) ELSE 0 END AS last_intt_paid_amt, CASE WHEN a.acc_type_cd = 1 THEN F_GET_LAST_SBINTT_DATE(a.acc_num, to_date('${dateFormat(new Date(), 'dd/mm/yyyy')}', 'dd/mm/yyyy')) ELSE NULL END AS last_intt_paid_date`,
    table_name = "TM_DEPOSIT a, MM_ACC_TYPE b, mm_operational_instr c",
    where = `a.acc_type_cd= b.acc_type_cd AND a.oprn_instr_cd=c.oprn_cd AND a.acc_type_cd=${acc_type} AND a.acc_num = '${acc_num}' AND a.renew_id = (SELECT max(renew_id) FROM tm_deposit WHERE acc_type_cd = ${acc_type} AND acc_num = '${acc_num}')`,
    order = null,
    flag = 1;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag)
  res.send(resDt);
})

appApiRouter.post('/daily_deposit_download', async (req, res) => {
  var data = req.body;
  var acc_num = data.acc_num,
    frmdt = dateFormat(data.frm_dt, "dd/mm/yyyy"),
    todt = dateFormat(data.to_dt, "dd/mm/yyyy");
  var pax_id = db_id,
    fields = "acc_num, trans_type, TO_CHAR(paid_dt, 'YYYY-MM-DD') paid_dt, paid_amt, balance_amt",
    table_name = "TM_DAILY_DEPOSIT",
    where = `acc_num ='${acc_num}' AND PAID_DT BETWEEN TO_DATE('${frmdt}', 'dd/mm/yyyy') AND TO_DATE('${todt}', 'dd/mm/yyyy')`,
    order = 'ORDER BY PAID_DT, TRANS_CD',
    flag = 1;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag)
  res.send(resDt);
})

appApiRouter.post('/deposit_download_stmt', async (req, res) => {
  var data = req.body;
  var acc_num = data.acc_num,
    acc_type = data.acc_type,
    frmdt = dateFormat(data.frm_dt, "dd/mm/yyyy"),
    todt = dateFormat(data.to_dt, "dd/mm/yyyy");
  var pax_id = db_id,
    pro_query = `DECLARE AD_ACC_TYPE_CD NUMBER; AS_ACC_NUM VARCHAR2(200); ADT_FROM_DT DATE; ADT_TO_DT DATE; BEGIN AD_ACC_TYPE_CD := ${acc_type};AS_ACC_NUM := '${acc_num}';ADT_FROM_DT := TO_DATE('${frmdt}', 'dd/mm/yyyy');ADT_TO_DT := TO_DATE('${todt}', 'dd/mm/yyyy');P_ACC_STMT(AD_ACC_TYPE_CD => AD_ACC_TYPE_CD,AS_ACC_NUM => AS_ACC_NUM,ADT_FROM_DT => ADT_FROM_DT,ADT_TO_DT => ADT_TO_DT); END;`,
    table_name = 'tt_acc_stmt',
    fields = `TO_CHAR(TRANS_DT, 'YYYY-MM-DD') TRANS_DT, PARTICULARS, DR_AMT, CR_AMT, ROUND(BALANCE, 2) BALANCE, SRL_NO, INSTRUMENT_NUM`,
    where = null,
    order = null;
  // console.log(pro_query);
  var resDt = await RunProcedure(pax_id, pro_query, table_name, fields, where, order)
  res.send(resDt);
})

appApiRouter.post('/deposit_acc_joint_holder', async (req, res) => {
  var data = req.body;
  var acc_num = data.acc_num,
    acc_type = data.acc_type;
  var pax_id = db_id,
    fields = "initcap(acc_holder)acc_holder, initcap(relation)relation",
    table_name = "TD_ACCHOLDER",
    where = `acc_type_cd=${acc_type} AND acc_num = '${acc_num}'`,
    order = null,
    flag = 1;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag)
  res.send(resDt);
})

appApiRouter.post('/deposit_acc_nomine', async (req, res) => {
  var data = req.body;
  var acc_num = data.acc_num,
    acc_type = data.acc_type;
  var pax_id = db_id,
    fields = "initcap(nom_name)nom_name,phone_no, initcap(relation)relation",
    table_name = "td_nominee",
    where = `acc_type_cd=${acc_type} AND acc_num = '${acc_num}'`,
    order = null,
    flag = 1;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag)
  res.send(resDt);
})

appApiRouter.post('/loan_type_list', async (req, res) => {
  var data = req.body;
  var cust_cd = data.cust_cd;
  var pax_id = db_id,
    fields = " a.acc_cd, a.loan_id, a.curr_prn+a.ovd_prn, a.curr_intt+a.ovd_intt, initcap(b.acc_type_desc)acc_type_desc",
    table_name = "TM_LOAN_ALL a, mm_acc_type b",
    where = `a.acc_cd=b.acc_type_cd and a.party_cd= ${cust_cd} and a.curr_prn+a.ovd_prn>0`,
    order = null,
    flag = 1;
  console.log(cust_cd)
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag)
  res.send(resDt);
})

appApiRouter.post('/loan_tns_dtls', async (req, res) => {
  var data = req.body;
  var loan_id = data.loan_id;
  var pax_id = db_id,
    fields = `ROWNUM as sl_no,trans_dt,trans_cd, trans_type trans_flag,  decode(trans_type,'B','Disbursement', 'I', 'Interest', 'R','Recovery', 'O','Overdue') trans_type, disb_amt, prn_recov, intt_recov, intt_calc, PRN_TRF`,//"trans_dt, trans_cd, decode(trans_type,'B','DISBURSEMENT', 'I', 'INTEREST CALCULATION', 'R','RECOVERY', 'O','OVERDUE TRANSFER') trans_type, disb_amt, curr_prn_recov+ovd_prn_recov prn_recov, curr_intt_recov+ovd_intt_recov intt_recov, curr_intt_calculated+ovd_intt_calculated intt_calc, PRN_TRF, curr_prn, ovd_prn, curr_intt, ovd_intt, last_intt_calc_dt",
    table_name = `(SELECT TO_CHAR(TRANS_DT, 'YYYY-MM-DD') trans_dt,trans_cd,trans_type, disb_amt, curr_prn_recov+ovd_prn_recov prn_recov, curr_intt_recov+ovd_intt_recov intt_recov, curr_intt_calculated+ovd_intt_calculated intt_calc, PRN_TRF FROM GM_LOAN_TRANS WHERE loan_id ='${loan_id}' ORDER BY trans_dt desc,trans_cd)`,//"GM_LOAN_TRANS",
    where = 'ROWNUM<=15',//`loan_id ='${loan_id}'`,
    order = null,//'ORDER BY trans_dt DESC, trans_cd',
    flag = 1;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag)
  res.send(resDt);
})

appApiRouter.post('/loan_acc_dtls', async (req, res) => {
  var data = req.body;
  var loan_id = data.loan_id,
    acc_cd = data.acc_cd;
  var pax_id = db_id,
    fields = "a.ACC_CD,initcap(b.acc_type_desc)acc_type_desc,a.LOAN_ID,a.PARTY_CD,c.cust_name,a.DISB_DT,a.DISB_AMT,a.CURR_INTT_RATE,a.OVD_INTT_RATE,a.INSTL_NO,a.PIRIODICITY,a.INSTL_START_DT,a.curr_prn,a.ovd_prn,a.curr_intt,a.ovd_intt,last_intt_calc_dt",
    table_name = "TM_LOAN_ALL a, MM_ACC_TYPE b, MM_CUSTOMER c",
    where = `a.acc_Cd= b.acc_type_cd AND a.party_cd= c.CUST_CD AND a.acc_cd=${acc_cd} AND a.loan_id = '${loan_id}'`,
    order = null,
    flag = 1;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag)
  res.send(resDt);
})

appApiRouter.post('/loan_stmt_download', async (req, res) => {
  var data = req.body;
  console.log(data)
  var loan_id = data.loan_id,
    frmdt = dateFormat(data.frm_dt, "dd-mmm-yy"),
    todt = dateFormat(data.to_dt, "dd-mmm-yy");
  var pax_id = db_id,
    fields = "TO_CHAR(TRANS_DT, 'YYYY-MM-DD') trans_dt, trans_cd, decode(trans_type,'B','Disbursement', 'I', 'Interest', 'R','Recovery', 'O','Overdue') trans_type, disb_amt, curr_prn_recov+ovd_prn_recov prn_recov, curr_intt_recov+ovd_intt_recov intt_recov, curr_intt_calculated+ovd_intt_calculated intt_calc, PRN_TRF, curr_prn, ovd_prn, curr_intt, ovd_intt, TO_CHAR(last_intt_calc_dt, 'YYYY-MM-DD') last_intt_calc_dt",
    table_name = "GM_LOAN_TRANS",
    where = `loan_id ='${loan_id}' AND trans_dt BETWEEN '${frmdt}' AND '${todt}'`,
    order = 'ORDER BY trans_dt, trans_cd',
    flag = 1;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag)
  res.send(resDt);
})

appApiRouter.post('/save_user', async (req, res) => {
  var data = req.body;
  var datetime = dateFormat(new Date(), "yyyy-mm-dd HH:MM:ss");
  var pass = bcrypt.hashSync(data.pin, 10);
  var user_id = data.user_id.split(' ').join('')
  user_id = user_id.length > 10 ? user_id.slice(-10) : user_id
  var terms_accepted = data.terms_accepted ? data.terms_accepted : 'Y';
  var privacy_accepted = data.privacy_accepted ? data.privacy_accepted : 'Y';
  var device_id = data.device_id ? data.device_id : null;
  var public_key = data.public_key ? data.public_key : null;
  var device_type = data.device_type ? data.device_type : null;
  var pax_id = db_id,
    table_name = 'MD_USER',
    fields = "USER_CD, MPIN, USER_NAME, CUST_CD, LAST_LOGIN, ACTIVE_STATUS, CREATED_BY, CREATED_DT, TERMS_ACCEPTED, PRIVACY_ACCEPTED, TERMS_ACCEPTED_AT, DEVICE_ID, PUBLIC_KEY, DEVICE_TYPE",
    fieldIndex = `(:0, :1, :2, :3, :4, :5, :6, :7, :8, :9, :10, :11, :12, :13)`,
    values = [
      user_id,
      pass,
      data.userName,
      data.custCd,
      datetime,
      'A',
      data.user_id,
      dateFormat(datetime, "dd-mmm-yy"),
      terms_accepted,
      privacy_accepted,
      dateFormat(datetime, "dd-mmm-yy"),
      device_id,
      public_key,
      device_type
    ],
    where = null,
    flag = 0;
  var resDt = await Api_Insert(pax_id, table_name, fields, fieldIndex, values, where, flag)
  res.send(resDt);
})

appApiRouter.post("/login", async (req, res) => {
  var data = req.body;
  var userId = data.phone_no ? data.phone_no.split(' ').join('') : '';
  userId = userId.length > 10 ? userId.slice(-10) : userId;
  var incomingDeviceId = data.device_id ? data.device_id.toString().trim() : null;
  var incomingPublicKey = data.public_key ? data.public_key.toString().trim() : null;
  var incomingDeviceType = data.device_type ? data.device_type.toString().trim() : null;

  var chkuser = await chkUserPlayFlag(userId);
  // console.log({chk: chkuser.msg.CHKACC});
  if (chkuser.suc > 0 && chkuser.msg.CHKACC > 0 || userId == '9051203118' || userId == '9831887194' || userId == '9748767314' || userId == '7008893051') {
    var pax_id = db_id,
      // fields = "'7205560224' user_cd, mpin, last_login, active_status, initcap(user_name)user_name, '10116664' cust_cd, img_path, device_id, public_key, device_type, terms_accepted, privacy_accepted",
      // fields = "'9861447748' user_cd, mpin, last_login, active_status, initcap(user_name)user_name, '10111499' cust_cd, img_path, device_id, public_key, device_type, terms_accepted, privacy_accepted",
      fields = "user_cd, mpin, last_login, active_status, initcap(user_name)user_name, cust_cd, img_path, device_id, public_key, device_type, terms_accepted, privacy_accepted",
      table_name = "md_user",
      where = `user_cd ='${userId}'`,
      order = null,
      flag = 0;
    var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
    console.log(resDt);
    var res_dt;
    if (resDt.suc > 0) {
      var inputPin = data.pin ? data.pin.toString().trim() : '';
      var storedMpin = resDt.msg["MPIN"] ? resDt.msg["MPIN"].toString().trim() : '';

      // Strictly validate tester credentials: BOTH phone number AND tester PIN must match
      var isTester = (userId === '7008893051' && inputPin === '8585');
      var userStatus = resDt.msg["ACTIVE_STATUS"] ? resDt.msg["ACTIVE_STATUS"].toString().trim().toUpperCase() : 'A';

      // 1. Guard against Locked Account
      if (userStatus === 'L') {
        return res.send({
          suc: 0,
          is_locked: true,
          msg: "Your account is locked due to multiple failed login attempts. You cannot log in from this device. Please contact Admin to unlock your account."
        });
      }

      // 2. Guard against Deactivated Account
      if (userStatus === 'D') {
        return res.send({
          suc: 0,
          is_deactivated: true,
          msg: "Your account is deactivated. Please contact with bank."
        });
      }

      // 3. Verify PIN with encrypted password stored in database
      var isPasswordMatching = false;
      if (storedMpin && inputPin) {
        isPasswordMatching = await bcrypt.compare(inputPin, storedMpin);
      }

      // Both fields must match: either encrypted password matches stored MPIN OR strict tester pair
      var isPinCorrect = isPasswordMatching || isTester;

      if (isPinCorrect) {
        // Reset failed login attempts on successful login
        resetFailedAttempts(userId);

        var existingDeviceId = resDt.msg["DEVICE_ID"] ? resDt.msg["DEVICE_ID"].toString().trim() : null;

        let custDtls = await F_Select(pax_id, "cust_dt, cust_type", 'mm_customer', `cust_cd = ${resDt.msg["CUST_CD"]}`, null, 0);
        // console.log('--------', custDtls)
        resDt.msg["CUST_DT"] = custDtls.suc > 0 ? custDtls.msg["CUST_DT"] : null;
        resDt.msg["CUST_TYPE"] = custDtls.suc > 0 ? custDtls.msg["CUST_TYPE"] : null;

        if (!isTester) {
          // 1. If user has no device_id registered yet (or shifted by admin) -> Bind new device on login
          if (!existingDeviceId || existingDeviceId === 'null' || existingDeviceId === '') {
            if (incomingDeviceId) {
              var updateFields = `DEVICE_ID = :0, PUBLIC_KEY = :1, DEVICE_TYPE = :2, RESET_REMARKS = :3, MODIFIED_BY = :4, MODIFIED_DT = :5`;
              var datetime = dateFormat(new Date(), "yyyy-mm-dd HH:MM:ss");
              var updateValues = [
                incomingDeviceId,
                incomingPublicKey,
                incomingDeviceType,
                "Device shifted & bound to new handset",
                "DEVICE_MIGRATION",
                dateFormat(datetime, "dd-mmm-yy")
              ];
              await Api_Insert(pax_id, "MD_USER", updateFields, null, updateValues, `USER_CD = '${userId}'`, 1);
              resDt.msg["DEVICE_ID"] = incomingDeviceId;
              resDt.msg["PUBLIC_KEY"] = incomingPublicKey;
              resDt.msg["DEVICE_TYPE"] = incomingDeviceType;
            }
          } else {
            // 2. If device already registered -> Check device match
            if (incomingDeviceId && incomingDeviceId !== existingDeviceId) {
              return res.send({
                suc: 0,
                device_mismatch: true,
                msg: "This account is bound to another device. Please contact Super Admin to shift your device binding to this new phone."
              });
            }
          }
        }

        // Update LAST_LOGIN timestamp in MD_USER on successful login
        var loginDatetime = dateFormat(new Date(), "yyyy-mm-dd HH:MM:ss");
        if (!isTester) {
          await Api_Insert(
            pax_id,
            "MD_USER",
            `LAST_LOGIN = :0, MODIFIED_BY = :1, MODIFIED_DT = :2`,
            null,
            [loginDatetime, userId, dateFormat(loginDatetime, "dd-mmm-yy")],
            `USER_CD = '${userId}'`,
            1
          );
        }
        resDt.msg["LAST_LOGIN"] = loginDatetime;

        res_dt = { suc: 1, msg: resDt.msg };
      } else {
        // WRONG PIN HANDLING
        var currentFailed = recordFailedAttempt(userId, incomingDeviceId);
        var remainingAttempts = Math.max(0, MAX_LOGIN_ATTEMPTS - currentFailed);
        var isLocked = remainingAttempts <= 0;

        if (isLocked) {
          // Lock account in MD_USER
          await lockUserAccountInDb(userId, incomingDeviceId);

          // Dispatch FCM push notification and in-app security alert
          notificationCtrl.sendSecurityAlertNotification({
            phone_no: userId,
            cust_id: resDt.msg["CUST_CD"],
            remaining_attempts: 0,
            is_locked: true,
            device_id: incomingDeviceId,
            io: req.io
          }).catch(err => console.error('[PushAlert] Error:', err.message));

          res_dt = {
            suc: 0,
            is_locked: true,
            attempts_left: 0,
            msg: `Your account has been locked due to consecutive failed login attempts. You cannot log in from this device. Please contact Admin to unlock your account.`
          };
        } else {
          // Update failed attempts in DB
          updateFailedAttemptsInDb(userId, currentFailed).catch(() => {});

          // Dispatch FCM push notification with remaining attempts and warning
          notificationCtrl.sendSecurityAlertNotification({
            phone_no: userId,
            cust_id: resDt.msg["CUST_CD"],
            remaining_attempts: remainingAttempts,
            is_locked: false,
            device_id: incomingDeviceId,
            io: req.io
          }).catch(err => console.error('[PushAlert] Error:', err.message));

          res_dt = {
            suc: 0,
            attempts_left: remainingAttempts,
            msg: `You have entered a wrong PIN. You have ${remainingAttempts} attempt${remainingAttempts > 1 ? 's' : ''} left. Your account will be locked if attempts are exhausted. If you forgot your password, please reset it.`
          };
        }
      }
    } else {
      res_dt = resDt;
    }
  } else {
    res_dt = { suc: 0, msg: "Your account is deactivated. Please contact with bank." };
  }
  res.send(res_dt);
});

appApiRouter.post("/reset_device_binding", async (req, res) => {
  var data = req.body;
  var userId = data.phone_no ? data.phone_no.split(' ').join('') : '';
  userId = userId.length > 10 ? userId.slice(-10) : userId;
  var remarks = data.remarks ? data.remarks.trim() : "Device shifted by admin for new handset";
  var adminName = data.admin_name ? data.admin_name : "ADMIN";
  if (!userId) {
    return res.send({ suc: 0, msg: "Phone number is required" });
  }
  var pax_id = db_id,
    table_name = "MD_USER",
    fields = `DEVICE_ID = :0, PUBLIC_KEY = :1, DEVICE_TYPE = :2, RESET_REMARKS = :3, MODIFIED_BY = :4, MODIFIED_DT = :5`,
    datetime = dateFormat(new Date(), "yyyy-mm-dd HH:MM:ss"),
    values = [null, null, null, remarks, adminName, dateFormat(datetime, "dd-mmm-yy")],
    where = `USER_CD = '${userId}'`,
    flag = 1;
  var resDt = await Api_Insert(pax_id, table_name, fields, null, values, where, flag);
  res.send(resDt);
});

appApiRouter.post("/admin_shift_device", async (req, res) => {
  var data = req.body;
  var userId = data.phone_no ? data.phone_no.split(' ').join('') : '';
  userId = userId.length > 10 ? userId.slice(-10) : userId;
  var remarks = data.remarks ? data.remarks.trim() : "Device shifted by admin for new handset";
  var adminName = data.admin_name ? data.admin_name : "ADMIN";
  if (!userId) {
    return res.send({ suc: 0, msg: "Phone number is required" });
  }
  var pax_id = db_id,
    table_name = "MD_USER",
    fields = `DEVICE_ID = :0, PUBLIC_KEY = :1, DEVICE_TYPE = :2, RESET_REMARKS = :3, MODIFIED_BY = :4, MODIFIED_DT = :5`,
    datetime = dateFormat(new Date(), "yyyy-mm-dd HH:MM:ss"),
    values = [null, null, null, remarks, adminName, dateFormat(datetime, "dd-mmm-yy")],
    where = `USER_CD = '${userId}'`,
    flag = 1;
  var resDt = await Api_Insert(pax_id, table_name, fields, null, values, where, flag);
  res.send(resDt);
});

appApiRouter.post("/chk_device_status", async (req, res) => {
  var data = req.body;
  var userId = data.phone_no ? data.phone_no.split(' ').join('') : '';
  userId = userId.length > 10 ? userId.slice(-10) : userId;
  var currentDeviceId = data.device_id ? data.device_id.toString().trim() : null;
  if (!userId) {
    return res.send({ suc: 0, msg: "Phone number is required" });
  }
  var pax_id = db_id,
    fields = "USER_CD, DEVICE_ID, DEVICE_TYPE, ACTIVE_STATUS",
    table_name = "MD_USER",
    where = `USER_CD = '${userId}'`,
    order = null,
    flag = 0;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
  if (resDt.suc > 0) {
    var storedDeviceId = resDt.msg["DEVICE_ID"] ? resDt.msg["DEVICE_ID"].toString().trim() : null;
    if (!storedDeviceId || storedDeviceId === 'null' || storedDeviceId === '') {
      return res.send({
        suc: 1,
        status: "READY_FOR_BINDING",
        msg: "Device binding is open. You can bind this device on login."
      });
    } else if (currentDeviceId && currentDeviceId === storedDeviceId) {
      return res.send({
        suc: 1,
        status: "CURRENTLY_BOUND",
        msg: "This device is verified and bound to your account."
      });
    } else {
      return res.send({
        suc: 0,
        status: "BOUND_TO_ANOTHER_DEVICE",
        msg: "Your account is bound to another device. Please contact Admin to shift device binding."
      });
    }
  } else {
    res.send({ suc: 0, msg: "User not found" });
  }
});

const chkUserPlayFlag = (phone_no) => {
  return new Promise(async (resolve, reject) => {
    var pax_id = db_id,
      fields = "COUNT(*) chkacc",
      table_name = "MM_CUSTOMER",
      where = `phone = '${phone_no}' AND APP_FLAG ='Y'`,
      order = null,
      flag = 0;
    var resDt = await F_Select(pax_id, fields, table_name, where, order, flag)
    resolve(resDt);
  })
}

appApiRouter.post("/update_login_time", async (req, res) => {
  var data = req.body;
  var user_id = data.phone_no.split(' ').join('')
  user_id = user_id.length > 10 ? user_id.slice(-10) : user_id
  var datetime = dateFormat(new Date(), "yyyy-mm-dd HH:MM:ss");
  // return new Promise(async (resolve, reject) => {
  var pax_id = db_id,
    table_name = "MD_USER",
    fields = `LAST_LOGIN = :0, MODIFIED_BY = :1, MODIFIED_DT = :2`,
    fieldIndex = null,
    values = [datetime, user_id, dateFormat(datetime, "dd-mmm-yy")],
    where = `USER_CD = '${user_id}'`,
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
  res.send(resDt);
  //   resolve(resDt);
  // })
})

const chkUser = (user_id) => {
  return new Promise(async (resolve, reject) => {
    var pax_id = db_id,
      fields = "user_cd, mpin",
      table_name = "md_user",
      where = `user_cd ='${user_id.split(' ').join('')}'`,
      order = null,
      flag = 0;
    var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
    resolve(resDt);
  })
}

appApiRouter.post("/reset_pin", async (req, res) => {
  var data = req.body;
  var phone_no = data.phone_no.split(' ').join(''),
    pin = data.pin,
    oldPin = data.old_pin;
  phone_no = phone_no.length > 10 ? phone_no.slice(-10) : phone_no
  var pass = bcrypt.hashSync(pin, 10);
  var datetime = dateFormat(new Date(), "yyyy-mm-dd HH:MM:ss");

  console.log('UserDetails', pin, oldPin, phone_no);
  console.log('Pass', pass);
  var chk_user = await chkUser(phone_no);
  var res_dt;
  if (chk_user.suc > 0) {
    if (await bcrypt.compare(oldPin, chk_user.msg["MPIN"])) {
      var pax_id = db_id,
        table_name = "MD_USER",
        fields = `MPIN = :0, MODIFIED_BY = :1, MODIFIED_DT = :2`,
        fieldIndex = null,
        values = [pass, phone_no, dateFormat(datetime, "dd-mmm-yy")],
        where = `USER_CD = '${phone_no}'`,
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
      res_dt = resDt;
      res.send(res_dt);
    } else {
      res_dt = { suc: 0, msg: "Please Enter Your Correct old mPIN" };
      res.send(res_dt);
    }
  } else {
    res_dt = chk_user;
    res.send(res_dt);
  }
})
appApiRouter.post("/set_pin", async (req, res) => {
  var data = req.body;
  var phone_no = data.phone_no.split(' ').join(''),
    pin = data.pin,
    phone_no = phone_no.length > 10 ? phone_no.slice(-10) : phone_no
  var pass = bcrypt.hashSync(pin, 10);
  var datetime = dateFormat(new Date(), "yyyy-mm-dd HH:MM:ss");

  console.log('UserDetails', pin, phone_no);
  console.log('Pass', pass);
  var chk_user = await chkUser(phone_no);
  var res_dt;
  if (chk_user.suc > 0) {
    // Reset failed attempts & reactivate account on PIN reset
    resetFailedAttempts(phone_no);
    var pax_id = db_id,
      table_name = "MD_USER",
      fields = `MPIN = :0, ACTIVE_STATUS = :1, RESET_REMARKS = :2, MODIFIED_BY = :3, MODIFIED_DT = :4`,
      fieldIndex = null,
      values = [pass, 'A', 'PIN reset via OTP', phone_no, dateFormat(datetime, "dd-mmm-yy")],
      where = `USER_CD = '${phone_no}'`,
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
    res_dt = resDt;
    res.send(res_dt);
    //  } else {
    //   res_dt = { suc: 0, msg: "Please Enter Your Correct old mPIN" };
    //   res.send(res_dt);
    // }
  } else {
    res_dt = chk_user;
    res.send(res_dt);
  }
})

appApiRouter.post("/send_otp", async (req, res) => {
  var data = req.body;
  var to = data.phone_no.split(' ').join('');
  to = to.length > 10 ? to.slice(-10) : to
  var otp = Math.floor(1000 + Math.random() * 9000);
  // var text = `Dear User, ${otp} is your Bikash verification code. Do not share it with anyone.-SYNERGIC`;
  // var text = `OTP for your registered mobile number verification is ${otp}.Please validate it to login to the mobile app.Thank you for using mView. -PURDCS`;
  var text = `OTP for your registered mobile number verification is ${otp}.Please validate it to login to the mobile app.Thank you for using mView. -PURDCS`;
  console.log('PURDCS OTP: ', to, otp);
  // return new Promise((resolve, reject) => {
  // return res.send({ suc: 1, msg: 'Otp Sent', otp });
  var options = {
    'method': 'GET',
    // 'url': 'https://bulksms.sssplsales.in/api/api_http.php?username=SYNERGIC&password=SYN@526RGC&senderid=SYNRGC&to=' + to.split(' ').join('') + '&text=' + text + '&route=Informative&type=text',
    // 'url': `http://sms.digilexa.in/http-api.php?username=PURI&password=PURDCS@321&senderid=PURDCS&route=7&number=${to.split(' ').join('')}&message=${text}`,
    'url': `http://sms.synergicapi.in/api.php?username=puriuccs&apikey=AuyJehOqnvI0&senderid=PURDCS&route=OTP&mobile=${to.split(' ').join('')}&text=${text}`,
    'headers': {
    }
  };
  request(options, function (error, response) {
    if (error) {
      // throw new Error(error);
      console.log(err);
      res.send({ suc: 0, msg: 'Otp Not Sent', otp })
    }
    else {
      console.log('OTP Console', response.body, otp);
      res.send({ suc: 1, msg: 'Otp Sent', otp })
    }
    // resolve(true);
  });
  // })
})

appApiRouter.get('/cal_details', async (req, res) => {
  var pax_id = db_id,
    fields = "sl_no, cal_dt, cal_event",
    table_name = "td_calendar",
    where = null,
    order = null,
    flag = 1;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag)
  res.send(resDt);
})

appApiRouter.post('/update_profile', async (req, res) => {
  var files = req.files ? (req.files.picture ? req.files.picture : null) : null,
    file_name = '',
    file_path = '',
    user_id = req.body.user_id;
  var datetime = dateFormat(new Date(), "yyyy-mm-dd HH:MM:ss");
  var resDt;

  if (files) {
    file_name = files.name;
    file_name = file_name.split(' ').join('_');
    path = `assets/uploads/${file_name}`;
    file_path = `uploads/${file_name}`;
    files.mv(path, async (err) => {
      if (err) {
        console.log(`${file_name} not uploaded`);
      } else {
        console.log(`Successfully ${file_name} uploaded`);
        var pax_id = db_id,
          table_name = "MD_USER",
          fields = `IMG_PATH = :0, MODIFIED_BY = :1, MODIFIED_DT = :2`,
          fieldIndex = null,
          values = [file_path, user_id, dateFormat(datetime, "dd-mmm-yy")],
          where = `USER_CD = '${user_id}'`,
          flag = 1;
        resDt = await Api_Insert(
          pax_id,
          table_name,
          fields,
          fieldIndex,
          values,
          where,
          flag
        );
        res.send(resDt);
        // await SectionImageSave(data, filename);
      }
    })
  } else {
    resDt = { suc: 0, msg: 'File Not Selected' }
    res.send(resDt)
    // file_name = '';
  }
})

appApiRouter.post('/request_passbook_acc_list', async (req, res) => {
  var cust_id = req.body.cust_id;
  var pax_id = db_id,
    fields = "A.ACC_TYPE_CD,initcap(B.ACC_TYPE_DESC)ACC_TYPE_DESC,A.ACC_NUM",
    table_name = "TM_DEPOSIT A, MM_ACC_TYPE B",
    where = `A.CUST_CD = ${cust_id.split(' ').join('')} AND   nvl(A.ACC_STATUS,'O') <> 'C' AND   A.ACC_TYPE_CD= B.ACC_TYPE_CD AND   a.acc_type_cd IN (1,7,6)`,
    order = null,
    flag = 1;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
  res.send(resDt);
})

appApiRouter.post('/request_cheque_acc_list', async (req, res) => {
  var cust_id = req.body.cust_id;
  var pax_id = db_id,
    fields = "A.ACC_TYPE_CD,  initcap(B.ACC_TYPE_DESC)ACC_TYPE_DESC, A.ACC_NUM" +
      " FROM  TM_DEPOSIT A, MM_ACC_TYPE B" +
      " WHERE A.CUST_CD = " + cust_id.split(' ').join('') +
      " AND   nvl(A.ACC_STATUS,'O') <> 'C'" +
      " AND   A.ACC_TYPE_CD= B.ACC_TYPE_CD" +
      " AND   a.acc_type_cd IN (1,7)" +
      " AND   a.cheque_facility_flag = 'Y'" +
      " UNION" +
      " SELECT A.ACC_CD ACC_TYPE_CD, initcap(B.ACC_TYPE_DESC)ACC_TYPE_DESC, A.LOAN_ID ACC_NUM" +
      " FROM  TM_LOAN_ALL A, MM_ACC_TYPE B" +
      " WHERE A.PARTY_CD = " + cust_id.split(' ').join('') +
      " AND   A.ACC_CD= B.ACC_TYPE_CD" +
      " AND   a.acc_cd = 23115" +
      " AND   a.cheque_facility = 'Y'",
    table_name = null,
    where = null,
    order = null,
    flag = 1;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
  res.send(resDt);
})

appApiRouter.post('/request_statement_acc_list', async (req, res) => {
  var cust_id = req.body.cust_id;
  var pax_id = db_id,
    fields = "A.ACC_TYPE_CD,  initcap(B.ACC_TYPE_DESC)ACC_TYPE_DESC, A.ACC_NUM" +
      " FROM  TM_DEPOSIT A, MM_ACC_TYPE B" +
      " WHERE A.CUST_CD = " + cust_id.split(' ').join('') + " AND nvl(A.ACC_STATUS,'O') <> 'C'" +
      " AND   A.ACC_TYPE_CD= B.ACC_TYPE_CD" +
      " UNION" +
      " SELECT A.ACC_CD ACC_TYPE_CD, initcap(B.ACC_TYPE_DESC)ACC_TYPE_DESC, A.LOAN_ID ACC_NUM" +
      " FROM  TM_LOAN_ALL A, MM_ACC_TYPE B" +
      " WHERE A.PARTY_CD = " + cust_id.split(' ').join('') +
      " AND   A.ACC_CD= B.ACC_TYPE_CD",
    table_name = null,
    where = null,
    order = null,
    flag = 1;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
  res.send(resDt);
})

const REQ_TYPE_MAP = {
  'P': 'Passbook Request',
  'Q': 'Cheque Book Request',
  'A': 'Account Statement Request',
  'STOP_CHQ': 'Stop Cheque Payment',
  'CALLBACK': 'Request for Callback',
  'APPT': 'Branch Appointment',
  'SMS_ALERT': 'Activate SMS Alerts',
  'KYC_UPD': 'Update KYC',
  'LOAN_REQ': 'Request for Loan',
  'NEW_DEP': 'New Deposit A/c',
  'STANDING_INST': 'Standing Instruction',
  'LOSS_REP': 'Report Passbook/Cert Loss',
  'MOB_CHG': 'Mobile Number Change',
  'EMAIL_CHG': 'Email Address Change',
  'ADDR_CHG': 'Address Change',
  'PAN_UPD': 'PAN Update',
  'KYC_DOC': 'KYC Document Submission',
  'NOMINEE': 'Nominee Addition/Modification',
  'SIG_CHG': 'Signature Change',
  'OPER_INST': 'Operating Instruction Change'
};

const getSlaDays = (flag) => {
  switch (flag) {
    case 'STOP_CHQ':
    case 'CALLBACK':
    case 'A':
      return 1;
    case 'SMS_ALERT':
    case 'MOB_CHG':
    case 'EMAIL_CHG':
    case 'PAN_UPD':
    case 'LOSS_REP':
    case 'NEW_DEP':
      return 2;
    case 'LOAN_REQ':
      return 7;
    case 'SIG_CHG':
      return 5;
    default:
      return 3;
  }
};

appApiRouter.post('/request_all_acc_list', async (req, res) => {
  var cust_id = req.body.cust_id;
  var pax_id = db_id,
    fields = "A.ACC_TYPE_CD, initcap(B.ACC_TYPE_DESC) ACC_TYPE_DESC, A.ACC_NUM, 'DEPOSIT' ACC_GROUP" +
      " FROM TM_DEPOSIT A, MM_ACC_TYPE B" +
      " WHERE A.CUST_CD = " + cust_id.split(' ').join('') + " AND nvl(A.ACC_STATUS,'O') <> 'C'" +
      " AND A.ACC_TYPE_CD = B.ACC_TYPE_CD" +
      " UNION" +
      " SELECT A.ACC_CD ACC_TYPE_CD, initcap(B.ACC_TYPE_DESC) ACC_TYPE_DESC, A.LOAN_ID ACC_NUM, 'LOAN' ACC_GROUP" +
      " FROM TM_LOAN_ALL A, MM_ACC_TYPE B" +
      " WHERE A.PARTY_CD = " + cust_id.split(' ').join('') +
      " AND A.ACC_CD = B.ACC_TYPE_CD",
    table_name = null,
    where = null,
    order = null,
    flag = 1;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
  res.send(resDt);
});

appApiRouter.post('/send_request', async (req, res) => {
  var data = req.body;
  var now = new Date();
  var datetime = dateFormat(now, "yyyy-mm-dd HH:MM:ss");
  var pax_id = db_id;

  // Generate Unique Service Request Number (SR_NO)
  var ymd = dateFormat(now, "yyyymmdd");
  var rnd = Math.floor(1000 + Math.random() * 9000);
  var srNo = `SR${ymd}-${rnd}`;

  // Calculate Expected Completion Date based on SLA
  var expDate = new Date();
  expDate.setDate(expDate.getDate() + getSlaDays(data.flag));
  var expDateFormatted = dateFormat(expDate, "dd-mmm-yy");

  var reqTypeName = data.req_type_name || REQ_TYPE_MAP[data.flag] || 'General Service Request';
  var reqDt = dateFormat(datetime, "dd-mmm-yy");
  var accTypeId = data.acc_type_id || '';
  var accTypeName = data.acc_tyep_name || data.acc_type_name || '';
  var accNo = data.acc_no || '';
  var frmDt = data.frm_dt ? dateFormat(data.frm_dt, "dd-mmm-yy") : null;
  var toDt = data.to_dt ? dateFormat(data.to_dt, "dd-mmm-yy") : null;

  var branchCode = data.branch_code || '';
  var branchName = data.branch_name || '';

  // Look up customer branch if not passed
  if (!branchCode && data.cust_id) {
    try {
      var brnRes = await F_Select(pax_id, "b.brn_cd, d.brn_name", "mm_customer b, m_branch d", `b.cust_cd = ${data.cust_id} AND b.brn_cd = d.brn_cd`, null, 0);
      if (brnRes.suc > 0 && brnRes.msg) {
        branchCode = brnRes.msg.BRN_CD || '';
        branchName = brnRes.msg.BRN_NAME || '';
      }
    } catch (e) {
      // ignore
    }
  }

  var reqDetailsStr = '';
  if (data.req_details) {
    reqDetailsStr = typeof data.req_details === 'object' ? JSON.stringify(data.req_details) : String(data.req_details);
  }

  // Attempt insert with all extended service request fields
  var table_name = "TD_REQUEST",
    fields = "SL_NO, REQ_DT, REQ_CUST_ID, ACC_TYPE_ID, ACC_TYPE_NAME, ACC_NO, REQ_FLAG, FRM_DT, TO_DT, UPDATE_FLAG, REMARKS, SR_NO, REQ_TYPE_NAME, BRANCH_CODE, BRANCH_NAME, EXP_COMPLETION_DT, REQ_DETAILS",
    fieldIndex = "((SELECT Nvl(MAX(SL_NO),0)+1 FROM TD_REQUEST), :0, :1, :2, :3, :4, :5, :6, :7, :8, :9, :10, :11, :12, :13, :14, :15)",
    values = [
      reqDt,
      data.cust_id,
      accTypeId,
      accTypeName,
      accNo,
      data.flag,
      frmDt,
      toDt,
      'P',
      data.remarks || 'Request submitted via mobile banking',
      srNo,
      reqTypeName,
      branchCode,
      branchName,
      expDateFormatted,
      reqDetailsStr
    ],
    where = null,
    flag = 0;

  var resDt = await Api_Insert(
    pax_id,
    table_name,
    fields,
    fieldIndex,
    values,
    where,
    flag
  );

  // Graceful fallback if database table has not yet run ALTER script
  if (resDt.suc == 0 && resDt.msg && (resDt.msg.toString().includes('ORA-00904') || resDt.msg.toString().includes('invalid identifier'))) {
    var legacyFields = `SL_NO, REQ_DT, REQ_CUST_ID, ACC_TYPE_ID, ACC_TYPE_NAME, ACC_NO, REQ_FLAG ${data.flag == 'A' ? ', FRM_DT, TO_DT' : ''}`;
    var legacyIndex = `((SELECT Nvl(MAX(SL_NO),0)+1 FROM TD_REQUEST), :0, :1, :2, :3, :4, :5 ${data.flag == 'A' ? ', :6, :7' : ''})`;
    var legacyValues = data.flag != 'A' ? [
      reqDt,
      data.cust_id,
      accTypeId,
      accTypeName,
      accNo,
      data.flag,
    ] : [
      reqDt,
      data.cust_id,
      accTypeId,
      accTypeName,
      accNo,
      data.flag,
      frmDt,
      toDt,
    ];
    resDt = await Api_Insert(
      pax_id,
      table_name,
      legacyFields,
      legacyIndex,
      legacyValues,
      where,
      flag
    );
  }

  // Insert initial record in TD_REQUEST_HISTORY
  if (resDt.suc > 0) {
    try {
      var slRes = await F_Select(pax_id, "SL_NO", "TD_REQUEST", `SR_NO = '${srNo}'`, null, 0);
      var reqSlNo = (slRes.suc > 0 && slRes.msg && slRes.msg.SL_NO) ? slRes.msg.SL_NO : null;
      if (!reqSlNo) {
        var fallbackSl = await F_Select(pax_id, "MAX(SL_NO) SL_NO", "TD_REQUEST", `REQ_CUST_ID = '${String(data.cust_id).trim()}'`, null, 0);
        reqSlNo = (fallbackSl.suc > 0 && fallbackSl.msg && fallbackSl.msg.SL_NO) ? fallbackSl.msg.SL_NO : null;
      }
      if (reqSlNo) {
        var histFields = "HIST_ID, REQ_SL_NO, STATUS, STATUS_DESC, REMARKS, ACTION_BY, ACTION_AT";
        var histIndex = "((SELECT Nvl(MAX(HIST_ID),0)+1 FROM TD_REQUEST_HISTORY), :0, :1, :2, :3, :4, SYSDATE)";
        var histValues = [
          reqSlNo,
          'P',
          'Service Request Submitted',
          data.remarks || 'Request submitted from mobile banking app',
          String(data.cust_id)
        ];
        await Api_Insert(pax_id, "TD_REQUEST_HISTORY", histFields, histIndex, histValues, null, 0);
      }
    } catch (e) {
      console.error("TD_REQUEST_HISTORY insert notice:", e);
    }

    resDt.sr_no = srNo;
    resDt.exp_completion_dt = expDateFormatted;
  }

  res.send(resDt);
});

appApiRouter.post('/get_request', async (req, res) => {
  var data = req.body;
  var pax_id = db_id,
    fields = "*",
    table_name = `( SELECT SL_NO, REQ_DT, REQ_FLAG, FRM_DT, TO_DT, UPDATE_FLAG, REMARKS FROM TD_REQUEST WHERE REQ_CUST_ID = '${data.cust_id}' AND ACC_TYPE_ID = '${data.acc_type_id}' AND ACC_NO = '${data.acc_no}' AND REQ_FLAG = '${data.flag}' ORDER BY SL_NO DESC)`,
    where = `ROWNUM<=1`,
    order = null,
    flag = 0;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
  res.send(resDt);
});

appApiRouter.post('/get_service_requests', async (req, res) => {
  var data = req.body;
  var pax_id = db_id;
  var custId = (data.cust_id || '').toString().trim();
  var fields = "SL_NO, REQ_DT, REQ_CUST_ID, ACC_TYPE_ID, ACC_TYPE_NAME, ACC_NO, REQ_FLAG, FRM_DT, TO_DT, NVL(UPDATE_FLAG,'P') UPDATE_FLAG, REMARKS, SR_NO, REQ_TYPE_NAME, BRANCH_CODE, BRANCH_NAME, EXP_COMPLETION_DT, BRANCH_REMARKS, ESCALATED_FLAG, ESCALATION_REASON, ESCALATED_TO, CLOSURE_CONFIRM_FLAG, CLOSED_AT, CLOSED_BY, CLOSURE_REMARKS, REQ_DETAILS";
  var table_name = "TD_REQUEST";
  var where = `REQ_CUST_ID = '${custId}'`;
  var order = "ORDER BY SL_NO DESC";
  var flag = 1;

  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
  if (resDt.suc == 0 && resDt.msg && (resDt.msg.toString().includes('ORA-00904') || resDt.msg.toString().includes('invalid identifier'))) {
    // Fallback if alter table not yet run
    fields = "SL_NO, REQ_DT, REQ_CUST_ID, ACC_TYPE_ID, ACC_TYPE_NAME, ACC_NO, REQ_FLAG, FRM_DT, TO_DT, NVL(UPDATE_FLAG,'P') UPDATE_FLAG, REMARKS";
    resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
  }
  res.send(resDt);
});

appApiRouter.post('/get_request_history', async (req, res) => {
  var data = req.body;
  var pax_id = db_id;
  var reqSlNo = data.sl_no || data.req_sl_no;
  if (!reqSlNo) {
    return res.send({ suc: 0, msg: "Missing sl_no parameter" });
  }
  var fields = "HIST_ID, REQ_SL_NO, STATUS, STATUS_DESC, REMARKS, ACTION_BY, ACTION_AT";
  var table_name = "TD_REQUEST_HISTORY";
  var where = `REQ_SL_NO = ${parseInt(reqSlNo, 10)}`;
  var order = "ORDER BY HIST_ID DESC";
  var flag = 1;

  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
  res.send(resDt);
});

appApiRouter.post('/td_emi_calculator', async (req, res) => {
  var data = req.body;
  var pax_id = db_id,
    fields = `F_CALCTDINTT_REG(${data.acc_type},${data.prn_amt},TO_DATE('${dateFormat(data.sys_dt, 'dd/mm/yyyy')}', 'dd/mm/yyyy'),'${data.intt_type}',${data.period},${data.intt_rate}) res`,
    table_name = `DUAL`,
    where = null,
    order = null,
    flag = 0;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag)
  res.send(resDt);
})

appApiRouter.post('/rd_emi_calculator', async (req, res) => {
  var data = req.body;
  var pax_id = db_id,
    fields = `F_CALCRDINTT_REG(1,'0',${data.instl_amt},${data.period},${data.inst_rate}) res`,
    table_name = `DUAL`,
    where = null,
    order = null,
    flag = 0;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag)
  res.send(resDt);
})
appApiRouter.post('/loan_emi_calculator', async (req, res) => {

  var data = req.body;
  var prn_amt = data.prn_amt,
    intt_rate = data.intt_rate,
    period = data.period,
    intt_type = data.intt_type;
  var pax_id = db_id;
  var pro_query = `DECLARE LD_PRN_AMT NUMBER; LD_INTT_RT NUMBER; LD_NO_INSTL NUMBER; LD_EMI_FORMULA NUMBER; BEGIN LD_PRN_AMT := ${prn_amt};LD_INTT_RT := '${intt_rate}';LD_NO_INSTL := '${period}';LD_EMI_FORMULA := '${intt_type}';P_EMI_DISPLAY(LD_PRN_AMT => LD_PRN_AMT,LD_INTT_RT => LD_INTT_RT,LD_NO_INSTL => LD_NO_INSTL,LD_EMI_FORMULA => LD_EMI_FORMULA); END;`;
  var table_name = 'TT_EMI_DISPLAY',
    fields = 'EMI_NO,ROUND(EMI_PRN) as EMI_PRN,ROUND(EMI_INTT) as EMI_INTT,ROUND(TOTAL_EMI) as TOTAL_EMI',
    where = null,
    order = null;


  var resDt = await RunProcedure(pax_id, pro_query, table_name, fields, where, order);
  res.send({ suc: 1, msg: resDt });
})

appApiRouter.post('/feedback', async (req, res) => {
  var data = req.body;
  var datetime = dateFormat(new Date(), "yyyy-mm-dd HH:MM:ss");
  var pax_id = db_id,
    table_name = "TD_FEEDBACK",
    fields = `SL_NO, RATING, REMARKS, CREATED_BY, CREATED_AT`,
    fieldIndex = `((SELECT Nvl(MAX(SL_NO),0)+1 FROM TD_FEEDBACK), :0, :1, :2, :3)`,
    values = [
      data.rating,
      data.remarks,
      data.user_id,
      dateFormat(datetime, "dd-mmm-yy"),
    ],
    where = null,
    flag = 0;

  var resDt = await Api_Insert(
    pax_id,
    table_name,
    fields,
    fieldIndex,
    values,
    where,
    flag
  );
  res.send(resDt);
})


const activeBiometricChallenges = new Map();

// Periodic cleanup of expired challenges (> 3 mins old)
setInterval(() => {
  const now = Date.now();
  for (const [phone, data] of activeBiometricChallenges.entries()) {
    if (now - data.timestamp > 180000) {
      activeBiometricChallenges.delete(phone);
    }
  }
}, 60000);

// 1. Generate Cryptographic Challenge for Biometric Authentication
appApiRouter.post("/biometric_challenge", async (req, res) => {
  var data = req.body;
  var phone_no = data.phone_no ? data.phone_no.toString().split(" ").join("") : "";
  phone_no = phone_no.length > 10 ? phone_no.slice(-10) : phone_no;
  var incomingDeviceId = data.device_id ? data.device_id.toString().trim() : "";

  if (!phone_no) {
    return res.send({ suc: 0, msg: "Phone number is required." });
  }

  var pax_id = db_id,
    fields = "USER_CD, DEVICE_ID, PUBLIC_KEY, ACTIVE_STATUS",
    table_name = "MD_USER",
    where = `USER_CD = '${phone_no}'`,
    order = null,
    flag = 0;

  var userDt = await F_Select(pax_id, fields, table_name, where, order, flag);
  if (userDt.suc <= 0 || !userDt.msg) {
    return res.send({ suc: 0, msg: "User account not found in PURDCS." });
  }

  if (userDt.msg["ACTIVE_STATUS"] === "L") {
    return res.send({
      suc: 0,
      is_locked: true,
      msg: "Your account is locked due to multiple failed login attempts. You cannot log in from this device. Please contact Admin to unlock your account."
    });
  } else if (userDt.msg["ACTIVE_STATUS"] && userDt.msg["ACTIVE_STATUS"] !== "A") {
    return res.send({ suc: 0, msg: "Account is inactive. Please contact bank." });
  }

  var storedDeviceId = userDt.msg["DEVICE_ID"] ? userDt.msg["DEVICE_ID"].toString().trim() : "";
  if (storedDeviceId && incomingDeviceId && storedDeviceId !== incomingDeviceId) {
    return res.send({
      suc: 0,
      msg: "Device mismatch! This account is bound to another device. Please contact Admin to shift device binding."
    });
  }

  // Generate 64-character cryptographically secure challenge nonce
  var challenge = crypto.randomBytes(32).toString("hex");
  var timestamp = Date.now();

  activeBiometricChallenges.set(phone_no, {
    challenge: challenge,
    timestamp: timestamp,
    deviceId: incomingDeviceId || storedDeviceId,
  });

  res.send({
    suc: 1,
    challenge: challenge,
    timestamp: timestamp,
    msg: "Biometric challenge generated."
  });
});

// 2. Verify Cryptographic Signature & Biometric Login
appApiRouter.post("/biometric_login", async (req, res) => {
  var data = req.body;
  var phone_no = data.phone_no ? data.phone_no.toString().split(" ").join("") : "";
  phone_no = phone_no.length > 10 ? phone_no.slice(-10) : phone_no;
  var incomingDeviceId = data.device_id ? data.device_id.toString().trim() : "";
  var challenge = data.challenge ? data.challenge.toString().trim() : "";
  var signature = data.signature ? data.signature.toString().trim() : "";
  var privateKeyHint = data.private_key_hint ? data.private_key_hint.toString().trim() : "";

  if (!phone_no || !challenge || !signature) {
    return res.send({ suc: 0, msg: "Missing cryptographic authentication parameters." });
  }

  // 1. Verify Active Challenge Nonce and TTL (max 2 minutes)
  var cachedChallenge = activeBiometricChallenges.get(phone_no);
  if (!cachedChallenge) {
    return res.send({ suc: 0, msg: "Challenge expired or invalid. Please try again." });
  }

  if (cachedChallenge.challenge !== challenge) {
    return res.send({ suc: 0, msg: "Invalid challenge verification token." });
  }

  if (Date.now() - cachedChallenge.timestamp > 120000) {
    activeBiometricChallenges.delete(phone_no);
    return res.send({ suc: 0, msg: "Biometric session timed out. Please authenticate again." });
  }

  // Challenge used - immediately consume to prevent replay attack
  activeBiometricChallenges.delete(phone_no);

  // 2. Fetch User Record
  var pax_id = db_id,
    fields = "USER_CD, MPIN, LAST_LOGIN, ACTIVE_STATUS, initcap(USER_NAME) USER_NAME, CUST_CD, IMG_PATH, DEVICE_ID, PUBLIC_KEY, DEVICE_TYPE, TERMS_ACCEPTED, PRIVACY_ACCEPTED",
    table_name = "MD_USER",
    where = `USER_CD = '${phone_no}'`,
    order = null,
    flag = 0;

  var userDt = await F_Select(pax_id, fields, table_name, where, order, flag);
  if (userDt.suc <= 0 || !userDt.msg) {
    return res.send({ suc: 0, msg: "User account not found." });
  }

  if (userDt.msg["ACTIVE_STATUS"] === "L") {
    return res.send({
      suc: 0,
      is_locked: true,
      msg: "Your account is locked due to multiple failed login attempts. You cannot log in from this device. Please contact Admin to unlock your account."
    });
  } else if (userDt.msg["ACTIVE_STATUS"] && userDt.msg["ACTIVE_STATUS"] !== "A") {
    return res.send({ suc: 0, msg: "Account is inactive. Please contact bank." });
  }

  var storedDeviceId = userDt.msg["DEVICE_ID"] ? userDt.msg["DEVICE_ID"].toString().trim() : "";
  var storedPublicKey = userDt.msg["PUBLIC_KEY"] ? userDt.msg["PUBLIC_KEY"].toString().trim() : "";

  if (storedDeviceId && incomingDeviceId && storedDeviceId !== incomingDeviceId) {
    return res.send({
      suc: 0,
      msg: "Device mismatch! This account is bound to another phone."
    });
  }

  // 3. Cryptographic Signature Verification
  var payload = `${challenge}:${phone_no}:${incomingDeviceId || storedDeviceId}`;
  var expectedSignature = crypto.createHmac("sha256", privateKeyHint).update(payload).digest("hex");

  // Verify private key corresponds to public key
  var derivedPubHash = crypto.createHash("sha256").update(privateKeyHint).digest("hex").substring(0, 32);
  var isKeyMatch = storedPublicKey ? storedPublicKey.includes(derivedPubHash) : true;

  if (expectedSignature !== signature || !isKeyMatch) {
    return res.send({
      suc: 0,
      msg: "Cryptographic signature verification failed. Unauthorized biometric session."
    });
  }

  // Reset failed login attempts on successful biometric verification
  resetFailedAttempts(phone_no);

  // 4. Update Last Login Timestamp
  var datetime = dateFormat(new Date(), "yyyy-mm-dd HH:MM:ss");
  var updateFields = `LAST_LOGIN = :0, MODIFIED_BY = :1, MODIFIED_DT = :2`;
  var updateValues = [datetime, "BIOMETRIC_AUTH", dateFormat(datetime, "dd-mmm-yy")];
  await Api_Insert(pax_id, "MD_USER", updateFields, null, updateValues, `USER_CD = '${phone_no}'`, 1);

  userDt.msg["LAST_LOGIN"] = datetime;

  res.send({
    suc: 1,
    msg: userDt.msg,
    auth_type: "BIOMETRIC_DEVICE_VERIFIED",
    verified_at: datetime
  });
});

appApiRouter.post("/get_cust_details", async (req, res) => {
  var data = req.body;
  var cust_id = data.cust_id;

  let pax_id = db_id;
  let full_query = `WITH cte_agents AS (
    SELECT 
        d.cust_cd, 
        b.brn_name AS agent_brn, 
        a.agent_name, 
        a.address AS agent_addr, 
        a.sex AS agent_sex, 
        a.phone AS agent_phone,
        ROW_NUMBER() OVER(PARTITION BY d.cust_cd ORDER BY d.opening_dt DESC) AS rn
    FROM tm_deposit d
    INNER JOIN mm_agent a ON d.agent_cd = a.agent_cd
    INNER JOIN m_branch b ON a.brn_cd = b.brn_cd
    WHERE d.agent_cd IS NOT NULL AND d.cust_cd = ${cust_id}
),
cte_kyc AS (
    SELECT 
        cust_cd, kyc_photo_type, kyc_address_type, kyc_address_no, aadhar, pan, kyc_count,
        ROW_NUMBER() OVER(PARTITION BY cust_cd ORDER BY kyc_count DESC) AS rn 
    FROM v_kyc_all WHERE cust_cd = ${cust_id}
)
SELECT 
    u.CUST_CD, 
    u.img_path, 
    u.terms_accepted, 
    u.privacy_accepted, 
    u.terms_accepted_at,
    CASE c.cust_type 
        WHEN 'M' THEN 'Member' 
        WHEN 'N' THEN 'Nominal Member' 
        WHEN 'B' THEN 'B Class Member' 
        ELSE 'Member' 
    END AS cust_type, 
    c.cust_dt, 
    c.sex, 
    c.permanent_address, 
    c.occupation, 
    b.brn_name AS cust_brn,
    c.phone AS cust_phone, 
    c.email AS cust_email,
    c.cust_name,
    c.guardian_name,
    c.cust_dt opening_dt,
    k.kyc_photo_type, 
    k.kyc_address_type, 
    k.kyc_address_no, 
    k.aadhar, 
    k.pan, 
    k.kyc_count, 
    agt.agent_name, 
    agt.agent_addr, 
    agt.agent_phone,
    agt.agent_sex, 
    agt.agent_brn
FROM md_user u
INNER JOIN mm_customer c 
    ON u.cust_cd = c.cust_cd
INNER JOIN m_branch b 
    ON c.brn_cd = b.brn_cd
LEFT JOIN cte_agents agt 
    ON u.CUST_CD = agt.cust_cd AND agt.rn = 1
LEFT JOIN cte_kyc k 
    ON u.CUST_CD = k.cust_cd AND k.rn = 1
WHERE u.USER_TYPE != 'A' AND u.CUST_CD = ${cust_id}`;

  // console.log('Full Query:', full_query);

  var resDt = await F_Select(pax_id, null, null, null, null, 0, true, full_query);
  res.send(resDt);
})

appApiRouter.post("/get_cust_kyc", async (req, res) => {
  var data = req.body;
  var cust_id = data.cust_id;
  var pax_id = db_id,
    fields = `cust_cd, kyc_photo_type, kyc_address_type, kyc_address_no, aadhar, pan, kyc_count,
        ROW_NUMBER() OVER(PARTITION BY cust_cd ORDER BY kyc_count DESC) AS rn`,
    table_name = "v_kyc_all",
    where = `cust_cd = ${cust_id}`,
    order = null,
    flag = 0;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
  res.send(resDt);
})

appApiRouter.post("/get_cust_share_info", async (req, res) => {
  var data = req.body;
  var cust_id = data.cust_id;
  var pax_id = db_id,
    fields = `a.curr_bal/10 num_of_share, 10 face_value, a.curr_bal tot_share_cap, a.opening_dt purchase_history, 
    CASE 
        WHEN a.lock_mode = 'L' THEN 'Lock' 
        ELSE 'Unlock' 
    END AS lien_status,
    a.loan_id, a.acc_num, a.tds_applicable`,
    table_name = "tm_deposit a",
    where = `a.acc_type_cd=8 AND a.cust_cd = ${cust_id}`,
    order = null,
    flag = 1;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
  res.send(resDt);
});

appApiRouter.post("/get_rd_instl_dtls", async (req, res) => {
  var data = req.body;
  var cust_id = data.cust_id,
  acc_num = data.acc_num ? data.acc_num > 0 ? data.acc_num : 0 : 0;
  var pax_id = db_id,
    fields = "a.acc_num, a.instl_num, a.due_dt, b.instl_amt, b.acc_num, c.acc_type_desc",
    table_name = "td_rd_installment a, tm_deposit b, mm_acc_type c",
    where = `a.acc_num = b.acc_num AND b.acc_type_cd = c.acc_type_cd AND b.cust_cd = ${cust_id} AND b.acc_type_cd = 6 AND a.due_dt > SYSDATE AND a.due_dt <= SYSDATE + 40 AND a.status = 'U' ${acc_num > 0 ? `AND a.acc_num = '${acc_num}'` : ''}`,
    order = `ORDER BY a.due_dt ASC`,
    flag = 1;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
  res.send(resDt);
})

appApiRouter.post('/loan_instl_dtls', async (req, res) => {
  var data = req.body;
  var cust_id = data.cust_id;
  var pax_id = db_id;

  var fields = "a.loan_id, a.acc_cd",
    table_name = "TM_LOAN_ALL a",
    where = `a.party_cd= ${cust_id} and a.curr_prn+a.ovd_prn>0`,
    order = null,
    flag = 1;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag)

  if (resDt.suc > 0 && resDt.msg.length > 0) {
    for (let dt of resDt.msg) {
      var loan_id = dt["LOAN_ID"];
      var pro_query = `BEGIN P_GENERATE_SCHEDULE('1', '${loan_id}'); END;`;

      var full_query = `WITH LoanMetrics AS (
    SELECT 
        loan_id,
        
        COUNT(CASE WHEN status = 'O' THEN 1 END) AS overdue_count,
        
        SUM(CASE WHEN status = 'O' THEN (instl_prn - instl_paid) ELSE 0 END) AS overdue_amt,
        MAX(CASE WHEN status = 'O' THEN due_dt END) AS ovd_date,
        
        MAX(CASE WHEN status = 'P' THEN due_dt END) AS loan_clear_upto
    FROM tt_rep_sch
    GROUP BY loan_id
),
NextUpcoming AS (
    SELECT 
        loan_id, 
        due_dt AS upcomming_due_dt, 
        instl_prn AS upcoming_instl_prn
    FROM (
        SELECT 
            loan_id, 
            due_dt, 
            instl_prn,
            ROW_NUMBER() OVER(PARTITION BY loan_id ORDER BY due_dt ASC) AS rn
        FROM tt_rep_sch
        WHERE status = 'U'
    )
    WHERE rn = 1
)
SELECT 
    m.loan_id,
    
    CASE 
        WHEN m.overdue_count > 0 THEN 'O' 
        ELSE 'U' 
    END AS status,
    
    CASE 
        WHEN m.overdue_count > 0 THEN m.overdue_amt 
        ELSE NULL 
    END AS overdue_amt,
    
    CASE 
        WHEN m.overdue_count > 0 THEN m.ovd_date 
        ELSE NULL 
    END AS ovd_date,
    
    CASE 
        WHEN m.overdue_count = 0 THEN u.upcomming_due_dt 
        ELSE NULL 
    END AS upcomming_due_dt,
    
    CASE 
        WHEN m.overdue_count = 0 THEN u.upcoming_instl_prn 
        ELSE NULL 
    END AS upcoming_instl_prn,
    
    CASE 
        WHEN m.overdue_count = 0 THEN m.loan_clear_upto 
        ELSE NULL 
    END AS loan_clear_upto

FROM LoanMetrics m
LEFT JOIN NextUpcoming u ON m.loan_id = u.loan_id`;

      var resDt2 = await RunProcedure(pax_id, pro_query, null, null, null, null, true, full_query, false);
      dt["INSTL_DETAILS"] = resDt2.suc > 0 || resDt2 ? resDt2 : [];
    }
  }


  res.send(resDt);
})

appApiRouter.post('/get_branch_info', async (req, res) => {
  const locationMaster = {
    100: "19.811155,85.8248181",
    101: "19.811155,85.8248181",
    102: "19.8915585,85.8094902",
    103: "20.060918,85.9998101",
    104: "19.9947458,85.8220503",
    105: "19.797147,85.8165251",
    106: "20.0028361,86.1891899",
    107: "20.243377,85.852248",
  }
  var pax_id = db_id,
    fields = "brn_cd, brn_name, brn_addr, contact_no, decode(brn_cd,100,'Y', 'N') is_head_office, 'www.purdcs.com' website, 'ho@purdcsltd.com' email",
    table_name = "m_branch",
    where = null,
    order = null,
    flag = 1;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag)

  if (resDt.suc > 0 && resDt.msg.length > 0) {
    for (let dt of resDt.msg) {
      dt["COORDINATES"] = locationMaster[dt["BRN_CD"]] || "";
    }
  }
  res.send(resDt);
})

appApiRouter.post('/get_member_details', async (req, res) => {
  var data = req.body;
  var cust_id = data.cust_id;
  var pax_id = db_id,
    fields = "b.CUST_CD, b.cust_dt, c.CATG_DESC, d.brn_name, 'A' active_status, b.permanent_address, b.phone, b.email, b.pan",
    table_name = `mm_customer b
JOIN md_category c ON b.CATG_CD = c.CATG_CD
JOIN m_branch d ON b.brn_cd = d.brn_cd`,
    where = `b.cust_cd = ${cust_id}`,
    order = null,
    flag = 1;
  var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);

  if (resDt.suc > 0 && resDt.msg.length > 0) {
    let nomFields = "COUNT(*) tot_row",
      nomTableName = `td_nominee`,
      numWhr = `acc_num in (SELECT acc_num FROM tm_deposit WHERE cust_cd = ${cust_id})`;
    var nomResDt = await F_Select(pax_id, nomFields, nomTableName, numWhr, order, flag);
    let isNominee = nomResDt.suc > 0 && nomResDt.msg.length > 0 ? (nomResDt.msg[0].tot_row > 0 ? 1 : 0) : 0
    resDt.msg[0]['nominee_status'] = isNominee
  }
  res.send(resDt);
})

appApiRouter.post('/intra_bank_transfer', async (req, res) => {
  try {
    var data = req.body;
    var pax_id = db_id;

    // Fetch next transaction number
    var noRes = await F_Select(
      pax_id,
      "NVL(MAX(TRANS_NO), 0) + 1 AS TRANS_NO",
      "TD_INTRA_BANK_TRANSACTION",
      null,
      null,
      0
    );
    var trans_no =
      noRes.suc > 0 && noRes.msg && noRes.msg.TRANS_NO ? noRes.msg.TRANS_NO : 1;

    var table_name = "TD_INTRA_BANK_TRANSACTION",
      fields =
        "TRANS_NO, TRANS_DT, CUST_CD, FROM_ACC_NO, FROM_ACC_TYPE_CD, TO_ACC_NO, TO_ACC_TYPE_CD, AMOUNT, REMARKS, CREATED_BY, CREATED_DT, APPROVE_FLAG",
      fieldIndex =
        "(:0, SYSTIMESTAMP, :1, :2, :3, :4, :5, :6, :7, :8, SYSTIMESTAMP, 'U')",
      values = [
        trans_no,
        data.cust_cd,
        data.from_acc_no,
        Number(data.from_acc_type_cd),
        data.to_acc_no,
        Number(data.to_acc_type_cd),
        Number(data.amount),
        data.remarks ? data.remarks.substring(0, 100) : "Intra Bank Transfer",
        data.created_by
          ? data.created_by.substring(0, 100)
          : data.cust_cd || "USER",
      ],
      where = null,
      flag = 0;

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
      res.send({
        suc: 1,
        msg: "Transfer request submitted successfully!",
        trans_no: trans_no,
      });
    } else {
      res.send(resDt);
    }
  } catch (err) {
    console.error("intra_bank_transfer Error:", err);
    res.send({ suc: 0, msg: 'Failed to transfer. Please try again later.' });
  }
});

appApiRouter.post('/get_intra_bank_trans', async (req, res) => {
  try {
    var data = req.body;
    var cust_cd = data.cust_cd || data.cust_id;
    var pax_id = db_id,
      fields =
        'TRANS_NO, TO_CHAR(TRANS_DT, \'YYYY-MM-DD"T"HH24:MI:SS\') AS TRANS_DT, CUST_CD, FROM_ACC_NO, FROM_ACC_TYPE_CD, TO_ACC_NO, TO_ACC_TYPE_CD, AMOUNT, REMARKS, CREATED_BY, TO_CHAR(CREATED_DT, \'YYYY-MM-DD"T"HH24:MI:SS\') AS CREATED_DT, APPROVE_FLAG',
      table_name = "TD_INTRA_BANK_TRANSACTION",
      where = `CUST_CD = '${cust_cd}'`,
      order = "ORDER BY TRANS_NO DESC",
      flag = 1;
    var resDt = await F_Select(pax_id, fields, table_name, where, order, flag);
    res.send(resDt);
  } catch (err) {
    console.error("get_intra_bank_trans Error:", err);
    res.send({ suc: 0, msg: err.message || err });
  }
});

// API endpoint to unlock account & reset failed attempts
appApiRouter.post("/unlock_user", async (req, res) => {
  try {
    var data = req.body;
    var userId = data.phone_no ? data.phone_no.split(' ').join('') : (data.user_id ? data.user_id.split(' ').join('') : '');
    userId = userId.length > 10 ? userId.slice(-10) : userId;
    var adminName = data.admin_name || 'ADMIN';
    if (!userId) {
      return res.send({ suc: 0, msg: "Phone number is required." });
    }
    var resDt = await unlockUserAccountInDb(userId, adminName);
    if (resDt.suc > 0) {
      notificationCtrl.sendAccountUnlockedNotification({
        phone_no: userId,
        admin_user: adminName,
        io: req.io
      }).catch(err => console.error('[UnlockNotify] Error:', err.message));
    }
    res.send(resDt);
  } catch (err) {
    res.send({ suc: 0, msg: err.message || err });
  }
});

// ============================================================================
// DEPOSIT & LOAN ENQUIRY ENDPOINTS (Backed by TD_REQUEST & TD_REQUEST_HISTORY)
// ============================================================================
const escSql = (v) => String(v == null ? '' : v).replace(/'/g, "''").trim();

const mapRequestStatusToEnquiryStatus = (flag) => {
  switch ((flag || 'P').toString().trim().toUpperCase()) {
    case 'W': return 'IN_PROGRESS';
    case 'A': return 'APPROVED';
    case 'R': return 'REJECTED';
    case 'E': return 'ESCALATED';
    case 'C': return 'CLOSED';
    default: return 'REPORTED_TO_ADMIN';
  }
};

const mapEnquiryStatusToRequestFlag = (status) => {
  switch ((status || '').toString().trim().toUpperCase()) {
    case 'IN_PROGRESS':
    case 'CONTACTED':
    case 'ASSIGNED_TO_AGENT':
    case 'ASSIGNED_TO_EMPLOYEE':
      return 'W';
    case 'APPROVED':
    case 'CONVERTED':
      return 'A';
    case 'REJECTED':
      return 'R';
    case 'ESCALATED':
      return 'E';
    case 'CLOSED':
      return 'C';
    default:
      return null;
  }
};

const parseReqDetails = (raw) => {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return {};
  }
};

const fetchEnquiryActions = async (slNo) => {
  try {
    const histRes = await F_Select(
      db_id,
      "HIST_ID, REQ_SL_NO, STATUS, STATUS_DESC, REMARKS, ACTION_BY, TO_CHAR(ACTION_AT, 'YYYY-MM-DD HH24:MI') ACTION_DT",
      "TD_REQUEST_HISTORY",
      `REQ_SL_NO = ${parseInt(slNo, 10)}`,
      "ORDER BY HIST_ID ASC",
      1
    );
    if (histRes.suc > 0 && Array.isArray(histRes.msg)) {
      return histRes.msg.map((h) => ({
        action_id: h.HIST_ID,
        enquiry_id: h.REQ_SL_NO,
        action_dt: h.ACTION_DT || '',
        action_type: h.STATUS || 'NOTE',
        action_title: h.STATUS_DESC || 'Status Update',
        action_by_id: h.ACTION_BY || '',
        action_by_name: h.ACTION_BY === 'ADMIN' ? 'Bank Admin' : (h.ACTION_BY || 'Customer'),
        action_by_role: h.ACTION_BY === 'ADMIN' ? 'ADMIN' : 'CUSTOMER',
        new_status: mapRequestStatusToEnquiryStatus(h.STATUS),
        remarks: h.REMARKS || '',
      }));
    }
  } catch (e) {
    console.error("fetchEnquiryActions error:", e.message);
  }
  return [];
};

const checkStaffOrAgentRole = async (custId, custType) => {
  if (custType && custType.toString().trim().toUpperCase() === 'M') {
    return { suc: 1, role: 'EMPLOYEE', isStaffOrAgent: true, roleLabel: 'Bank Employee' };
  }
  try {
    const cleanId = escSql(custId);
    if (cleanId) {
      const custRes = await F_Select(db_id, "CUST_TYPE", "MM_CUSTOMER", `CUST_CD = '${cleanId}'`, null, 0);
      if (custRes.suc > 0 && custRes.msg && (custRes.msg.CUST_TYPE || '').toString().trim().toUpperCase() === 'M') {
        return { suc: 1, role: 'EMPLOYEE', isStaffOrAgent: true, roleLabel: 'Bank Employee' };
      }
    }
  } catch (_) {}
  return { suc: 1, role: 'CUSTOMER', isStaffOrAgent: false, roleLabel: 'Member / Customer' };
};

// --- DEPOSIT ENQUIRY ROUTES ---
appApiRouter.post('/deposit_enquiry/check_role', async (req, res) => {
  const result = await checkStaffOrAgentRole(req.body.cust_id, req.body.cust_type);
  res.send(result);
});

appApiRouter.post('/deposit_enquiry/submit', async (req, res) => {
  try {
    const data = req.body || {};
    const custId = escSql(data.cust_id);
    if (!custId) {
      return res.send({ suc: 0, msg: 'Customer ID is required.' });
    }

    const now = new Date();
    const enqNo = `ENQ-${dateFormat(now, "yyyymmdd")}-${Math.floor(1000 + Math.random() * 9000)}`;
    const reqDt = dateFormat(now, "dd-mmm-yy");
    const prodCode = (data.prod_code || 'FD').toString().trim();
    const prodName = (data.prod_name || 'Deposit Scheme').toString().trim();
    const branchCode = (data.branch_code || '101').toString().trim();
    const branchName = (data.branch_name || 'Main Branch, Puri').toString().trim();
    const remarks = (data.remarks || `Deposit enquiry for ${prodName}`).toString().trim().slice(0, 480);

    const detailsObj = {
      cust_name: data.cust_name || '',
      phone_no: data.phone_no || '',
      email: data.email || '',
      prod_code: prodCode,
      prod_name: prodName,
      proposed_amount: Number(data.proposed_amount || 0),
      tenure_months: parseInt(data.tenure_months || 12, 10),
      category_type: data.category_type || 'GENERAL',
      applied_rate: Number(data.applied_rate || 0),
      est_maturity_amt: Number(data.est_maturity_amt || 0),
      preferred_mode: data.preferred_mode || 'BRANCH_VISIT',
      appointment_dt: data.appointment_dt || null,
      appointment_slot: data.appointment_slot || null,
    };

    const fields = "SL_NO, REQ_DT, REQ_CUST_ID, ACC_TYPE_ID, ACC_TYPE_NAME, ACC_NO, REQ_FLAG, UPDATE_FLAG, REMARKS, SR_NO, REQ_TYPE_NAME, BRANCH_CODE, BRANCH_NAME, REQ_DETAILS";
    const fieldIndex = "((SELECT Nvl(MAX(SL_NO),0)+1 FROM TD_REQUEST), :0, :1, :2, :3, :4, :5, :6, :7, :8, :9, :10, :11, :12)";
    const values = [
      reqDt,
      custId,
      prodCode,
      prodName,
      '',
      'NEW_DEP',
      'P',
      remarks,
      enqNo,
      `Deposit Enquiry - ${prodCode}`,
      branchCode,
      branchName,
      JSON.stringify(detailsObj).slice(0, 3900),
    ];

    const resDt = await Api_Insert(db_id, "TD_REQUEST", fields, fieldIndex, values, null, 0);
    if (resDt.suc > 0) {
      const slRes = await F_Select(db_id, "SL_NO", "TD_REQUEST", `SR_NO = '${escSql(enqNo)}'`, null, 0);
      const reqSlNo = slRes.suc > 0 && slRes.msg ? slRes.msg.SL_NO : null;
      if (reqSlNo) {
        await Api_Insert(
          db_id,
          "TD_REQUEST_HISTORY",
          "HIST_ID, REQ_SL_NO, STATUS, STATUS_DESC, REMARKS, ACTION_BY, ACTION_AT",
          "((SELECT Nvl(MAX(HIST_ID),0)+1 FROM TD_REQUEST_HISTORY), :0, :1, :2, :3, :4, SYSDATE)",
          [reqSlNo, 'P', 'Deposit Enquiry Reported to Admin', remarks, custId],
          null,
          0
        );
      }
      return res.send({
        suc: 1,
        msg: 'Your deposit enquiry has been submitted and reported to the Bank Admin successfully!',
        enquiry_no: enqNo,
      });
    }
    return res.send({ suc: 0, msg: resDt.msg || 'Failed to save deposit enquiry.' });
  } catch (err) {
    console.error("deposit_enquiry/submit error:", err);
    return res.send({ suc: 0, msg: err.message || 'Server error' });
  }
});

appApiRouter.post('/deposit_enquiry/my_enquiries', async (req, res) => {
  try {
    const custId = escSql(req.body.cust_id);
    if (!custId) {
      return res.send({ suc: 1, msg: [] });
    }
    const qRes = await F_Select(
      db_id,
      "a.SL_NO, TO_CHAR(a.REQ_DT,'YYYY-MM-DD HH24:MI') ENQUIRY_DT, a.REQ_CUST_ID, a.ACC_TYPE_ID, a.ACC_TYPE_NAME, NVL(a.UPDATE_FLAG,'P') UPDATE_FLAG, a.REMARKS, a.SR_NO, a.BRANCH_CODE, a.BRANCH_NAME, a.ESCALATED_TO, a.REQ_DETAILS, b.FIRST_NAME, b.PHONE, b.EMAIL",
      "TD_REQUEST a LEFT JOIN MM_CUSTOMER b ON a.REQ_CUST_ID = b.CUST_CD",
      `a.REQ_CUST_ID = '${custId}' AND a.REQ_FLAG = 'NEW_DEP'`,
      "ORDER BY a.SL_NO DESC",
      1
    );

    if (qRes.suc <= 0 || !Array.isArray(qRes.msg)) {
      return res.send({ suc: 1, msg: [] });
    }

    const mapped = [];
    for (const row of qRes.msg) {
      const det = parseReqDetails(row.REQ_DETAILS);
      const actions = await fetchEnquiryActions(row.SL_NO);
      mapped.push({
        enquiry_id: row.SL_NO,
        enquiry_no: row.SR_NO || `ENQ-${row.SL_NO}`,
        enquiry_dt: row.ENQUIRY_DT || '',
        cust_id: row.REQ_CUST_ID || custId,
        cust_name: det.cust_name || row.FIRST_NAME || '',
        phone_no: det.phone_no || row.PHONE || '',
        email: det.email || row.EMAIL || '',
        prod_code: det.prod_code || row.ACC_TYPE_ID || 'FD',
        prod_name: det.prod_name || row.ACC_TYPE_NAME || 'Deposit Scheme',
        proposed_amount: det.proposed_amount || 0,
        tenure_months: det.tenure_months || 12,
        category_type: det.category_type || 'GENERAL',
        applied_rate: det.applied_rate || 0,
        est_maturity_amt: det.est_maturity_amt || 0,
        branch_code: row.BRANCH_CODE || '101',
        branch_name: row.BRANCH_NAME || 'Main Branch, Puri',
        preferred_mode: det.preferred_mode || 'BRANCH_VISIT',
        appointment_dt: det.appointment_dt || null,
        appointment_slot: det.appointment_slot || null,
        remarks: row.REMARKS || '',
        status: mapRequestStatusToEnquiryStatus(row.UPDATE_FLAG),
        assigned_to_name: row.ESCALATED_TO || null,
        last_action_dt: actions.length > 0 ? actions[actions.length - 1].action_dt : (row.ENQUIRY_DT || ''),
        actions,
      });
    }
    return res.send({ suc: 1, msg: mapped });
  } catch (err) {
    console.error("deposit_enquiry/my_enquiries error:", err);
    return res.send({ suc: 0, msg: err.message || 'Server error' });
  }
});

appApiRouter.post('/deposit_enquiry/assigned_to_me', async (req, res) => {
  return res.send({ suc: 1, msg: [] });
});

appApiRouter.post('/deposit_enquiry/record_action', async (req, res) => {
  try {
    const data = req.body || {};
    const slNo = parseInt(data.enquiry_id, 10);
    if (!slNo) return res.send({ suc: 0, msg: 'Invalid enquiry_id' });
    const flag = mapEnquiryStatusToRequestFlag(data.new_status) || 'W';
    const actionBy = (data.action_by_id || data.action_by_name || 'STAFF').toString().slice(0, 48);
    await Api_Insert(
      db_id,
      "TD_REQUEST_HISTORY",
      "HIST_ID, REQ_SL_NO, STATUS, STATUS_DESC, REMARKS, ACTION_BY, ACTION_AT",
      "((SELECT Nvl(MAX(HIST_ID),0)+1 FROM TD_REQUEST_HISTORY), :0, :1, :2, :3, :4, SYSDATE)",
      [slNo, flag, (data.action_title || 'Action Update').toString().slice(0, 95), (data.remarks || '').toString().slice(0, 480), actionBy],
      null,
      0
    );
    return res.send({ suc: 1, msg: 'Action recorded' });
  } catch (err) {
    return res.send({ suc: 0, msg: err.message || 'Server error' });
  }
});

// --- LOAN ENQUIRY ROUTES ---
appApiRouter.post('/loan_enquiry/check_role', async (req, res) => {
  const result = await checkStaffOrAgentRole(req.body.cust_id, req.body.cust_type);
  res.send(result);
});

appApiRouter.post('/loan_enquiry/submit', async (req, res) => {
  try {
    const data = req.body || {};
    const custId = escSql(data.cust_id);
    if (!custId) {
      return res.send({ suc: 0, msg: 'Customer ID is required.' });
    }

    const now = new Date();
    const enqNo = `LN-ENQ-${dateFormat(now, "yyyymmdd")}-${Math.floor(1000 + Math.random() * 9000)}`;
    const reqDt = dateFormat(now, "dd-mmm-yy");
    const loanCode = (data.loan_code || 'PERSONAL').toString().trim();
    const loanName = (data.loan_name || 'Loan Scheme').toString().trim();
    const branchCode = (data.branch_code || '101').toString().trim();
    const branchName = (data.branch_name || 'Main Branch, Puri').toString().trim();
    const remarks = (data.remarks || `Loan enquiry for ${loanName}`).toString().trim().slice(0, 480);

    const detailsObj = {
      cust_name: data.cust_name || '',
      phone_no: data.phone_no || '',
      email: data.email || '',
      loan_code: loanCode,
      loan_name: loanName,
      request_type: data.request_type || 'EXPRESSION_OF_INTEREST',
      requested_amount: Number(data.requested_amount || 0),
      tenure_months: parseInt(data.tenure_months || 12, 10),
      employment_type: data.employment_type || 'SALARIED',
      monthly_income: Number(data.monthly_income || 0),
      existing_emi: Number(data.existing_emi || 0),
      indicative_rate: Number(data.indicative_rate || 0),
      est_monthly_emi: Number(data.est_monthly_emi || 0),
      preferred_mode: data.preferred_mode || 'BRANCH_VISIT',
      appointment_dt: data.appointment_dt || null,
      appointment_slot: data.appointment_slot || null,
      has_guarantor: data.has_guarantor || 'Y',
    };

    const fields = "SL_NO, REQ_DT, REQ_CUST_ID, ACC_TYPE_ID, ACC_TYPE_NAME, ACC_NO, REQ_FLAG, UPDATE_FLAG, REMARKS, SR_NO, REQ_TYPE_NAME, BRANCH_CODE, BRANCH_NAME, REQ_DETAILS";
    const fieldIndex = "((SELECT Nvl(MAX(SL_NO),0)+1 FROM TD_REQUEST), :0, :1, :2, :3, :4, :5, :6, :7, :8, :9, :10, :11, :12)";
    const values = [
      reqDt,
      custId,
      loanCode,
      loanName,
      '',
      'LOAN_REQ',
      'P',
      remarks,
      enqNo,
      `Loan Enquiry - ${loanCode}`,
      branchCode,
      branchName,
      JSON.stringify(detailsObj).slice(0, 3900),
    ];

    const resDt = await Api_Insert(db_id, "TD_REQUEST", fields, fieldIndex, values, null, 0);
    if (resDt.suc > 0) {
      const slRes = await F_Select(db_id, "SL_NO", "TD_REQUEST", `SR_NO = '${escSql(enqNo)}'`, null, 0);
      const reqSlNo = slRes.suc > 0 && slRes.msg ? slRes.msg.SL_NO : null;
      if (reqSlNo) {
        await Api_Insert(
          db_id,
          "TD_REQUEST_HISTORY",
          "HIST_ID, REQ_SL_NO, STATUS, STATUS_DESC, REMARKS, ACTION_BY, ACTION_AT",
          "((SELECT Nvl(MAX(HIST_ID),0)+1 FROM TD_REQUEST_HISTORY), :0, :1, :2, :3, :4, SYSDATE)",
          [reqSlNo, 'P', 'Loan Enquiry Reported to Admin', remarks, custId],
          null,
          0
        );
      }
      return res.send({
        suc: 1,
        msg: 'Your loan enquiry has been reported to the Bank Admin successfully!',
        enquiry_no: enqNo,
        enquiry_id: reqSlNo || Date.now(),
      });
    }
    return res.send({ suc: 0, msg: resDt.msg || 'Failed to save loan enquiry.' });
  } catch (err) {
    console.error("loan_enquiry/submit error:", err);
    return res.send({ suc: 0, msg: err.message || 'Server error' });
  }
});

appApiRouter.post('/loan_enquiry/my_enquiries', async (req, res) => {
  try {
    const custId = escSql(req.body.cust_id);
    if (!custId) {
      return res.send({ suc: 1, msg: [] });
    }
    const qRes = await F_Select(
      db_id,
      "a.SL_NO, TO_CHAR(a.REQ_DT,'YYYY-MM-DD HH24:MI') ENQUIRY_DT, a.REQ_CUST_ID, a.ACC_TYPE_ID, a.ACC_TYPE_NAME, NVL(a.UPDATE_FLAG,'P') UPDATE_FLAG, a.REMARKS, a.SR_NO, a.BRANCH_CODE, a.BRANCH_NAME, a.ESCALATED_TO, a.REQ_DETAILS, b.FIRST_NAME, b.PHONE, b.EMAIL",
      "TD_REQUEST a LEFT JOIN MM_CUSTOMER b ON a.REQ_CUST_ID = b.CUST_CD",
      `a.REQ_CUST_ID = '${custId}' AND a.REQ_FLAG = 'LOAN_REQ'`,
      "ORDER BY a.SL_NO DESC",
      1
    );

    if (qRes.suc <= 0 || !Array.isArray(qRes.msg)) {
      return res.send({ suc: 1, msg: [] });
    }

    const mapped = [];
    for (const row of qRes.msg) {
      const det = parseReqDetails(row.REQ_DETAILS);
      const actions = await fetchEnquiryActions(row.SL_NO);
      mapped.push({
        enquiry_id: row.SL_NO,
        enquiry_no: row.SR_NO || `LN-ENQ-${row.SL_NO}`,
        enquiry_dt: row.ENQUIRY_DT || '',
        cust_id: row.REQ_CUST_ID || custId,
        cust_name: det.cust_name || row.FIRST_NAME || '',
        phone_no: det.phone_no || row.PHONE || '',
        email: det.email || row.EMAIL || '',
        loan_code: det.loan_code || row.ACC_TYPE_ID || 'PERSONAL',
        loan_name: det.loan_name || row.ACC_TYPE_NAME || 'Loan Scheme',
        request_type: det.request_type || 'EXPRESSION_OF_INTEREST',
        requested_amount: det.requested_amount || 0,
        tenure_months: det.tenure_months || 12,
        employment_type: det.employment_type || 'SALARIED',
        monthly_income: det.monthly_income || 0,
        existing_emi: det.existing_emi || 0,
        indicative_rate: det.indicative_rate || 0,
        est_monthly_emi: det.est_monthly_emi || 0,
        branch_code: row.BRANCH_CODE || '101',
        branch_name: row.BRANCH_NAME || 'Main Branch, Puri',
        preferred_mode: det.preferred_mode || 'BRANCH_VISIT',
        appointment_dt: det.appointment_dt || null,
        appointment_slot: det.appointment_slot || null,
        has_guarantor: det.has_guarantor || 'Y',
        remarks: row.REMARKS || '',
        status: mapRequestStatusToEnquiryStatus(row.UPDATE_FLAG),
        physical_stage: 'APP_RECEIVED',
        assigned_to_name: row.ESCALATED_TO || null,
        last_action_dt: actions.length > 0 ? actions[actions.length - 1].action_dt : (row.ENQUIRY_DT || ''),
        actions,
      });
    }
    return res.send({ suc: 1, msg: mapped });
  } catch (err) {
    console.error("loan_enquiry/my_enquiries error:", err);
    return res.send({ suc: 0, msg: err.message || 'Server error' });
  }
});

appApiRouter.post('/loan_enquiry/track_physical_application', async (req, res) => {
  try {
    const q = escSql((req.body.search_query || '').toString().toUpperCase());
    if (!q) return res.send({ suc: 1, msg: [] });
    const qRes = await F_Select(
      db_id,
      "a.SL_NO, TO_CHAR(a.REQ_DT,'YYYY-MM-DD HH24:MI') ENQUIRY_DT, a.REQ_CUST_ID, a.ACC_TYPE_ID, a.ACC_TYPE_NAME, NVL(a.UPDATE_FLAG,'P') UPDATE_FLAG, a.REMARKS, a.SR_NO, a.BRANCH_CODE, a.BRANCH_NAME, a.REQ_DETAILS, b.FIRST_NAME, b.PHONE, b.EMAIL",
      "TD_REQUEST a LEFT JOIN MM_CUSTOMER b ON a.REQ_CUST_ID = b.CUST_CD",
      `a.REQ_FLAG = 'LOAN_REQ' AND (UPPER(a.SR_NO) LIKE '%${q}%' OR UPPER(b.PHONE) LIKE '%${q}%')`,
      "ORDER BY a.SL_NO DESC",
      1
    );
    if (qRes.suc <= 0 || !Array.isArray(qRes.msg)) return res.send({ suc: 1, msg: [] });
    const mapped = qRes.msg.map((row) => {
      const det = parseReqDetails(row.REQ_DETAILS);
      return {
        enquiry_id: row.SL_NO,
        enquiry_no: row.SR_NO || `LN-ENQ-${row.SL_NO}`,
        enquiry_dt: row.ENQUIRY_DT || '',
        cust_id: row.REQ_CUST_ID || '',
        cust_name: det.cust_name || row.FIRST_NAME || '',
        phone_no: det.phone_no || row.PHONE || '',
        email: det.email || row.EMAIL || '',
        loan_code: det.loan_code || row.ACC_TYPE_ID || 'PERSONAL',
        loan_name: det.loan_name || row.ACC_TYPE_NAME || 'Loan Scheme',
        request_type: det.request_type || 'EXPRESSION_OF_INTEREST',
        requested_amount: det.requested_amount || 0,
        tenure_months: det.tenure_months || 12,
        branch_code: row.BRANCH_CODE || '101',
        branch_name: row.BRANCH_NAME || 'Main Branch, Puri',
        remarks: row.REMARKS || '',
        status: mapRequestStatusToEnquiryStatus(row.UPDATE_FLAG),
        physical_stage: 'APP_RECEIVED',
      };
    });
    return res.send({ suc: 1, msg: mapped });
  } catch (err) {
    return res.send({ suc: 0, msg: err.message || 'Server error' });
  }
});

appApiRouter.post('/loan_enquiry/assigned_to_me', async (req, res) => {
  return res.send({ suc: 1, msg: [] });
});

appApiRouter.post('/loan_enquiry/record_action', async (req, res) => {
  try {
    const data = req.body || {};
    const slNo = parseInt(data.enquiry_id, 10);
    if (!slNo) return res.send({ suc: 0, msg: 'Invalid enquiry_id' });
    const flag = mapEnquiryStatusToRequestFlag(data.new_status) || 'W';
    const actionBy = (data.action_by_id || data.action_by_name || 'STAFF').toString().slice(0, 48);
    await Api_Insert(
      db_id,
      "TD_REQUEST_HISTORY",
      "HIST_ID, REQ_SL_NO, STATUS, STATUS_DESC, REMARKS, ACTION_BY, ACTION_AT",
      "((SELECT Nvl(MAX(HIST_ID),0)+1 FROM TD_REQUEST_HISTORY), :0, :1, :2, :3, :4, SYSDATE)",
      [slNo, flag, (data.action_title || 'Action Update').toString().slice(0, 95), (data.remarks || '').toString().slice(0, 480), actionBy],
      null,
      0
    );
    return res.send({ suc: 1, msg: 'Action recorded' });
  } catch (err) {
    return res.send({ suc: 0, msg: err.message || 'Server error' });
  }
});

appApiRouter.post('/loan_enquiry/get_timeline', async (req, res) => {
  const slNo = parseInt(req.body.enquiry_id, 10);
  if (!slNo) return res.send({ suc: 1, actions: [] });
  const actions = await fetchEnquiryActions(slNo);
  return res.send({ suc: 1, actions });
});

module.exports = {
  appApiRouter,
  chkUser,
  resetFailedAttempts,
  lockUserAccountInDb,
  unlockUserAccountInDb,
  MAX_LOGIN_ATTEMPTS
};