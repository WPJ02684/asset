function currentEmail() {
  try {
    return trimText(Session.getActiveUser().getEmail()).toLowerCase();
  } catch (err) {
    return '';
  }
}

function findUser(email) {
  var users = readTable('Users');
  for (var i = 0; i < users.length; i++) {
    if (users[i].email.toLowerCase() === email) return users[i];
  }
  return null;
}

function requireUser() {
  var email = currentEmail();
  if (!email) throw new Error('無法取得 Google 帳號，請重新開啟並授權');
  var user = findUser(email);
  if (!user || user.active !== 'true') throw new Error('無權限');
  return user;
}

function requireAction(action) {
  var user = requireUser();
  if (!can(user.role, action)) throw new Error('無權限');
  return user;
}

function publicUser(user) {
  return {
    email: user.email,
    name: user.name,
    role: user.role,
    roleLabel: ROLE_LABELS[user.role] || user.role
  };
}

function apiBootstrap() {
  try {
    if (!spreadsheetId()) return { ok: false, code: 'setup' };
    var email = currentEmail();
    if (!email) return { ok: false, code: 'noemail' };
    var user = findUser(email);
    if (!user || user.active !== 'true') return { ok: false, code: 'forbidden', email: email };
    return {
      ok: true,
      user: publicUser(user),
      access: permissionsFor(user.role),
      masters: masterBundle(),
      labels: {
        status: STATUS_LABELS,
        movement: MOVEMENT_LABELS,
        field: FIELD_LABELS,
        role: ROLE_LABELS
      },
      pendingCount: countPendingApprovals()
    };
  } catch (err) {
    return { ok: false, code: 'error', message: err.message };
  }
}

function apiListUsers() {
  requireAction('manageUsers');
  return stripRows(readTable('Users')).map(function (user) {
    user.roleLabel = ROLE_LABELS[user.role] || user.role;
    return user;
  });
}

function apiSaveUser(payload) {
  var actor = requireAction('manageUsers');
  payload = payload || {};
  var email = trimText(payload.email).toLowerCase();
  var name = trimText(payload.name);
  if (!name) throw new Error('姓名為必填');
  var next = {
    email: email,
    name: name,
    role: payload.role,
    active: payload.active === false || payload.active === 'false' ? 'false' : 'true'
  };
  return withLock(function () {
    var users = readTable('Users');
    var error = validateUserChange(users, actor.email, next);
    if (error) throw new Error(error);
    var existing = null;
    users.forEach(function (user) {
      if (user.email.toLowerCase() === email) existing = user;
    });
    var stamp = nowTaipei();
    var record = {
      email: email,
      name: name,
      role: next.role,
      active: next.active,
      createdAt: existing ? existing.createdAt : stamp,
      updatedAt: stamp
    };
    if (existing) updateRecord('Users', existing._row, record);
    else appendRecord('Users', record);
    record.roleLabel = ROLE_LABELS[record.role] || record.role;
    return record;
  });
}
