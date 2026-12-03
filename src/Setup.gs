/**
 * 在 Apps Script 編輯器手動執行一次。
 * 若尚未設定 SPREADSHEET_ID，會建立新試算表並寫入指令碼屬性。
 * 部署：clasp login && clasp create --type webapp --title 資產管理 && clasp push
 */
function setupSpreadsheet() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('SPREADSHEET_ID');
  var ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.create('資產管理');
  if (!id) props.setProperty('SPREADSHEET_ID', ss.getId());

  ensureGuide(ss);
  Object.keys(SHEET_HEADERS).forEach(function (name) {
    ensureSheet(ss, name);
  });
  removeDefaultSheet(ss);
  ss.setActiveSheet(ss.getSheetByName('說明'));
  ss.moveActiveSheet(1);

  seedMasters();
  seedManager();
  return { spreadsheetId: ss.getId(), url: ss.getUrl() };
}

function ensureGuide(ss) {
  var sheet = ss.getSheetByName('說明');
  if (!sheet) sheet = ss.insertSheet('說明', 0);
  var lines = [
    '資產清冊只由系統寫入',
    '請用 Web App 登記領用、歸還、移轉、送修、修畢、報廢與作廢。直接修改這份試算表不會留下異動紀錄，也可能覆寫系統寫入的資料。',
    '總務可以建檔、登記日常異動、盤點，以及提出報廢或作廢申請。',
    '管理者才可以核准或退回申請、作廢時填寫原因、管理帳號，以及匯出清冊和異動紀錄。',
    '允許清單在 Users 工作表。角色 staff 是總務，manager 是管理者。停用請把 active 改成 false，或在 Web App 的帳號頁操作。'
  ];
  lines.forEach(function (line, index) {
    sheet.getRange(index + 1, 1).setValue(line);
  });
  sheet.setColumnWidth(1, 720);
  sheet.getRange(1, 1).setFontWeight('bold').setFontSize(16);
}

function removeDefaultSheet(ss) {
  ['工作表1', 'Sheet1'].forEach(function (name) {
    var sheet = ss.getSheetByName(name);
    if (sheet && ss.getSheets().length > 1) ss.deleteSheet(sheet);
  });
}

function seedMasters() {
  if (readTable('Companies').length === 0) {
    appendRecord('Companies', { id: 'co0001', name: '天長地久', active: 'true' });
  }
  if (readTable('Categories').length === 0) {
    [
      ['cat0001', '未分類'],
      ['cat0002', '資訊設備'],
      ['cat0003', '辦公家具'],
      ['cat0004', '家電'],
      ['cat0005', '其他']
    ].forEach(function (item) {
      appendRecord('Categories', { id: item[0], name: item[1], active: 'true' });
    });
  }
  if (readTable('Locations').length === 0) {
    appendRecord('Locations', { id: 'loc0001', name: '4F', active: 'true' });
    appendRecord('Locations', { id: 'loc0002', name: '12F', active: 'true' });
  }
}

function seedManager() {
  if (readTable('Users').length > 0) return;
  var email = trimText(Session.getEffectiveUser().getEmail()).toLowerCase();
  if (!email) throw new Error('無法取得執行者的 Google 帳號，請用有權限的帳號在編輯器執行 setupSpreadsheet');
  var stamp = nowTaipei();
  appendRecord('Users', {
    email: email,
    name: '管理者',
    role: 'manager',
    active: 'true',
    createdAt: stamp,
    updatedAt: stamp
  });
}
