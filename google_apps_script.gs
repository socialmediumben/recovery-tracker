/**
 * RECOVERY TRACKER - Google Apps Script Backend (v2.5.1 - Reliable Deletion & Multi-Device Sync)
 * 
 * Instructions:
 * 1. Open your Google Sheet.
 * 2. Go to Extensions > Apps Script.
 * 3. Replace all code in Code.gs with this exact file.
 * 4. Click Save (disk icon).
 * 5. Click Deploy > Manage deployments > Edit (pencil icon) > Version: New version > Deploy.
 *    (Or Deploy > New deployment if setting up for the first time.)
 * 6. Set 'Execute as': Me
 * 7. Set 'Who has access': Anyone  <-- CRITICAL!
 * 8. Click Deploy, authorize access if prompted, and ensure the Web App URL is pasted into Recovery Tracker Settings.
 */

function getSpreadsheet() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function toIsoString(val) {
  if (!val) return '';
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function setupSheets() {
  const ss = getSpreadsheet();
  if (!ss) return;

  // 1. Medications Sheet
  let medSheet = ss.getSheetByName('Medications');
  if (!medSheet) {
    medSheet = ss.insertSheet('Medications');
    medSheet.appendRow(['id', 'name', 'type', 'quantity', 'unit', 'minIntervalHours', 'scheduledSlots', 'notes', 'updatedAt']);
    medSheet.getRange(1, 1, 1, 9).setFontWeight('bold').setBackground('#4A5568').setFontColor('#FFFFFF');
  }

  // 2. Medication Dose Logs Sheet
  let logSheet = ss.getSheetByName('DoseLogs');
  if (!logSheet) {
    logSheet = ss.insertSheet('DoseLogs');
    logSheet.appendRow(['id', 'medicationId', 'medicationName', 'type', 'quantity', 'unit', 'timestamp', 'timeSlot', 'notes']);
    logSheet.getRange(1, 1, 1, 9).setFontWeight('bold').setBackground('#2B6CB0').setFontColor('#FFFFFF');
  }

  // 3. Medical Drain Logs Sheet
  let drainSheet = ss.getSheetByName('DrainLogs');
  if (!drainSheet) {
    drainSheet = ss.insertSheet('DrainLogs');
    drainSheet.appendRow(['id', 'drainId', 'drainName', 'volumeMl', 'fluidCharacter', 'timestamp', 'notes']);
    drainSheet.getRange(1, 1, 1, 7).setFontWeight('bold').setBackground('#9B2C2C').setFontColor('#FFFFFF');
  }

  // 4. Deleted Items Tombstones Sheet (prevents deleted items from reappearing across devices)
  let deletedSheet = ss.getSheetByName('DeletedItems');
  if (!deletedSheet) {
    deletedSheet = ss.insertSheet('DeletedItems');
    deletedSheet.appendRow(['id', 'deletedAt']);
    deletedSheet.getRange(1, 1, 1, 2).setFontWeight('bold').setBackground('#475569').setFontColor('#FFFFFF');
  }
}

function doGet(e) {
  const callback = (e && e.parameter) ? e.parameter.callback : null;
  const lock = LockService.getScriptLock();
  const hasLock = lock.tryLock(15000);
  if (!hasLock) {
    return respond({ status: 'error', message: 'Spreadsheet busy, please retry.' }, callback);
  }

  try {
    setupSheets();
    const params = (e && e.parameter) ? e.parameter : {};
    const action = params.action || 'get_all';

    // Save action via GET/JSONP fallback
    if (action === 'save_all' && params.data) {
      let rawData = params.data;
      try {
        JSON.parse(rawData);
      } catch (_) {
        rawData = decodeURIComponent(rawData);
      }
      const dataObj = JSON.parse(rawData);
      saveAllData(
        dataObj.medications || [],
        dataObj.logs || [],
        dataObj.drainLogs || [],
        dataObj.deletedIds || {}
      );
      return respond({ status: 'success', message: 'Data saved successfully' }, callback);
    }

    // Default Action: Fetch all data
    const ss = getSpreadsheet();
    if (!ss) return respond({ status: 'error', message: 'Spreadsheet not bound.' }, callback);

    const medSheet = ss.getSheetByName('Medications');
    const logSheet = ss.getSheetByName('DoseLogs');
    const drainSheet = ss.getSheetByName('DrainLogs');
    const deletedSheet = ss.getSheetByName('DeletedItems');

    const medData = getSheetObjects(medSheet);
    const logData = getSheetObjects(logSheet);
    const drainData = getSheetObjects(drainSheet);
    const deletedData = getSheetObjects(deletedSheet);

    const medications = medData.map(m => ({
      id: String(m.id || ''),
      name: String(m.name || ''),
      type: String(m.type || 'as-needed'),
      quantity: Number(m.quantity || 1),
      unit: String(m.unit || 'Tablet'),
      minIntervalHours: Number(m.minIntervalHours || 0),
      scheduledSlots: m.scheduledSlots ? String(m.scheduledSlots).split(',').filter(Boolean) : [],
      notes: String(m.notes || ''),
      updatedAt: toIsoString(m.updatedAt)
    })).filter(m => m.id);

    const logs = logData.map(l => ({
      id: String(l.id || ''),
      medicationId: String(l.medicationId || ''),
      medicationName: String(l.medicationName || ''),
      type: String(l.type || 'as-needed'),
      quantity: Number(l.quantity || 1),
      unit: String(l.unit || 'Tablet'),
      timestamp: toIsoString(l.timestamp),
      timeSlot: String(l.timeSlot || ''),
      notes: String(l.notes || '')
    })).filter(l => l.id);

    const drainLogs = drainData.map(d => ({
      id: String(d.id || ''),
      drainId: String(d.drainId || ''),
      drainName: String(d.drainName || ''),
      volumeMl: Number(d.volumeMl || 0),
      fluidCharacter: String(d.fluidCharacter || ''),
      timestamp: toIsoString(d.timestamp),
      notes: String(d.notes || '')
    })).filter(d => d.id);

    const deletedIds = {};
    deletedData.forEach(item => {
      const id = String(item.id || '');
      if (id) {
        deletedIds[id] = toIsoString(item.deletedAt);
      }
    });

    return respond({ status: 'success', data: { medications, logs, drainLogs, deletedIds } }, callback);
  } catch (err) {
    return respond({ status: 'error', message: err.toString() }, callback);
  } finally {
    lock.releaseLock();
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  const hasLock = lock.tryLock(15000);
  if (!hasLock) {
    return respond({ status: 'error', message: 'Spreadsheet busy, please retry.' }, null);
  }

  try {
    setupSheets();
    let postData = {};
    if (e && e.postData && e.postData.contents) {
      postData = JSON.parse(e.postData.contents);
    }

    const action = postData.action || 'save_all';

    if (action === 'save_all') {
      saveAllData(
        postData.medications || [],
        postData.logs || [],
        postData.drainLogs || [],
        postData.deletedIds || {}
      );
      return respond({ status: 'success', message: 'All data synchronized successfully.' }, null);
    }

    return respond({ status: 'error', message: 'Unknown action parameter' }, null);
  } catch (err) {
    return respond({ status: 'error', message: err.toString() }, null);
  } finally {
    lock.releaseLock();
  }
}

function writeSheetRows(sheet, headers, rows, headerBg) {
  sheet.clearContents();
  const allRows = [headers].concat(rows);
  sheet.getRange(1, 1, allRows.length, headers.length).setValues(allRows);
  sheet.getRange(1, 1, 1, headers.length)
    .setFontWeight('bold')
    .setBackground(headerBg)
    .setFontColor('#FFFFFF');
}

function saveAllData(medications, logs, drainLogs, deletedIds) {
  const ss = getSpreadsheet();
  if (!ss) return;

  // Save Medications
  const medSheet = ss.getSheetByName('Medications');
  const medRows = medications.map(m => [
    m.id,
    m.name,
    m.type,
    m.quantity,
    m.unit,
    m.minIntervalHours || 0,
    Array.isArray(m.scheduledSlots) ? m.scheduledSlots.join(',') : '',
    m.notes || '',
    m.updatedAt || new Date().toISOString()
  ]);
  writeSheetRows(
    medSheet,
    ['id', 'name', 'type', 'quantity', 'unit', 'minIntervalHours', 'scheduledSlots', 'notes', 'updatedAt'],
    medRows,
    '#4A5568'
  );

  // Save Dose Logs
  const logSheet = ss.getSheetByName('DoseLogs');
  const logRows = logs.map(l => [
    l.id,
    l.medicationId,
    l.medicationName,
    l.type,
    l.quantity,
    l.unit,
    l.timestamp,
    l.timeSlot || '',
    l.notes || ''
  ]);
  writeSheetRows(
    logSheet,
    ['id', 'medicationId', 'medicationName', 'type', 'quantity', 'unit', 'timestamp', 'timeSlot', 'notes'],
    logRows,
    '#2B6CB0'
  );

  // Save Drain Logs
  const drainSheet = ss.getSheetByName('DrainLogs');
  const drainRows = drainLogs.map(d => [
    d.id,
    d.drainId,
    d.drainName,
    d.volumeMl || 0,
    d.fluidCharacter || '',
    d.timestamp || '',
    d.notes || ''
  ]);
  writeSheetRows(
    drainSheet,
    ['id', 'drainId', 'drainName', 'volumeMl', 'fluidCharacter', 'timestamp', 'notes'],
    drainRows,
    '#9B2C2C'
  );

  // Save Deleted Item Tombstones
  const deletedSheet = ss.getSheetByName('DeletedItems');
  const deletedObj = deletedIds && typeof deletedIds === 'object' ? deletedIds : {};
  const deletedRows = Object.keys(deletedObj)
    .filter(id => id)
    .map(id => [id, deletedObj[id] || new Date().toISOString()]);
  writeSheetRows(
    deletedSheet,
    ['id', 'deletedAt'],
    deletedRows,
    '#475569'
  );

  SpreadsheetApp.flush();
}

function getSheetObjects(sheet) {
  if (!sheet) return [];
  const rows = sheet.getDataRange().getValues();
  if (rows.length <= 1) return [];
  const headers = rows[0];
  const objects = [];

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row[0]) continue;
    const obj = {};
    for (let j = 0; j < headers.length; j++) {
      obj[headers[j]] = row[j];
    }
    objects.push(obj);
  }
  return objects;
}

function respond(payload, callback) {
  if (callback) {
    const jsonpOutput = callback + '(' + JSON.stringify(payload) + ')';
    return ContentService.createTextOutput(jsonpOutput)
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}
