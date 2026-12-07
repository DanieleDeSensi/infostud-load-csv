// ==UserScript==
// @name infostud carica CSV
// @namespace https://github.com/mauman/infostud-load-csv
// @version 0.2.2
// @description  set the status of all students to "Rinuncia/Bocciato/Assente/Lode/voto"; on the "Prenota" page, book the students of a CSV that are not yet booked
// @match https://stud.infostud.uniroma1.it/Sest/NuovaVerb/*
// @copyright 2021, mauman
// @author The Sapienza Computer Science Programming Team
// @require http://code.jquery.com/jquery-latest.js
// @updateURL https://github.com/mauman/infostud-load-csv/raw/main/infostud-load-csv.user.js
// @downloadURL https://github.com/mauman/infostud-load-csv/raw/main/infostud-load-csv.user.js
// ==/UserScript==

'use strict';

var $ = window.jQuery;

// ---------------------------------------------------------------------------
// "Prenota" page (PrenotazioneEsame.jsp): book the students of the CSV that
// are not booked yet.
//
// Infostud books ONE student per form submission and reloads the page, so the
// work is done as a small state machine persisted in sessionStorage: on every
// page load we check whether the student we just submitted shows up in the
// "prenotati" list, then submit the next one.
//
// Only plain DOM APIs and addEventListener are used here (no inline onclick,
// no "$"), because the page also loads prototype.js which redefines "$".
// ---------------------------------------------------------------------------
var BOOK_KEY = 'infostudLoadCsvBooking';
var BOOK_DELAY_MS = 1500;     // pause between steps (time to hit "Stop", gentle on the server)
var BOOK_MAX_AGE_MS = 120000; // a run not touched for 2 minutes is considered abandoned

function bookLoad() {
  var state = null;
  try { state = JSON.parse(sessionStorage.getItem(BOOK_KEY)); } catch (e) { state = null; }
  if (state && (Date.now() - state.ts) > BOOK_MAX_AGE_MS) {   // stale run: never resume it
    sessionStorage.removeItem(BOOK_KEY);
    return null;
  }
  return state;
}

function bookSave(state) {
  if (state) { state.ts = Date.now(); sessionStorage.setItem(BOOK_KEY, JSON.stringify(state)); }
  else       { sessionStorage.removeItem(BOOK_KEY); }
}

function bookNavigate(url) { location.href = url; }

function bookSetStatus(text) {
  var el = document.getElementById('bookStatus');
  if (el) { el.textContent = text; }
}

// Text of the page without our own panel.
function bookPageText() {
  var clone = document.body.cloneNode(true);
  var own = clone.querySelector('#bookPanel');
  if (own) { own.parentNode.removeChild(own); }
  return (clone.textContent || '').replace(/\s+/g, ' ').trim();
}

// URL of the booking page of this appeal, same as the "Prenota" link of the appeals list.
function bookBaseUrl() {
  var q = function (name, dflt) {
    var m = new RegExp('[?&]' + name + '=([^&#]*)').exec(location.search);
    return m ? m[1] : dflt;
  };
  var verb = document.forms['primoForm'].elements['CODI_IDEN_VERB'].value;
  return 'PrenotazioneEsame.jsp?SC=4&ST=1&CODI_IDEN_VERB=' + encodeURIComponent(verb) +
         '&CODI_FUNZ=' + q('CODI_FUNZ', '439') + '&UTEN=' + q('UTEN', '');
}

// The "Chiudi" button of the result/warning page (not the one of the top menu).
// We NEVER click "Conferma": that would force a booking Infostud warns about.
function bookFindChiudi() {
  var found = null;
  document.querySelectorAll('a, button, input[type=button], input[type=submit], input[type=image]').forEach(function (el) {
    var label = ((el.tagName === 'INPUT' ? el.value : el.textContent) || '').trim().toLowerCase();
    if (label === 'chiudi' && !el.closest('#menugen') && !el.closest('#bookPanel')) { found = el; }
  });
  return found;
}

// Same CSV conventions as the verbalization page: first column = matriculation,
// separators , ; or tab. Rows whose first cell is not a number (header) are skipped.
function bookParseMatriculations(csvData) {
  var seen = {};
  var list = [];
  csvData.split('\n').forEach(function (row) {
    var cell = row.replace('\r', '').replaceAll('\t', ',').replaceAll(';', ',').split(',')[0];
    var n = Number(cell);
    if (cell.trim() !== '' && !isNaN(n) && n > 0 && !seen[n]) {
      seen[n] = true;
      list.push(String(n));
    }
  });
  return list;
}

// ---- the list of booked students (div#prenota) ----------------------------
// Infostud shows it 30 rows at a time ("pagina 1 di 3", links "Avanti"/"Indietro"),
// so a student may be on a page that is not on screen: see bookScanStep().

// Matriculations of the rows on the current page. A row looks like
// "<td>CAO DAHAO (13/08/2006) - 2283733</td>" in the second cell.
function bookVisibleBooked() {
  var out = [];
  var box = document.getElementById('prenota');
  if (!box) { return out; }
  box.querySelectorAll('tr').forEach(function (tr) {
    var td = tr.cells[1];
    var m = td ? /-\s*(\d+)\s*$/.exec(td.textContent.trim()) : null;
    if (m) { out.push(String(Number(m[1]))); }
  });
  return out;
}

function bookPager() {
  var res = {page: 1, total: 1, next: null, prev: null};
  var box = document.getElementById('prenota');
  if (!box) { return res; }
  var m = /pagina\s+(\d+)\s+di\s+(\d+)/i.exec(box.textContent);
  if (m) { res.page = Number(m[1]); res.total = Number(m[2]); }
  box.querySelectorAll('a').forEach(function (a) {
    var t = a.textContent.trim().toLowerCase();
    if (t === 'avanti') { res.next = a; }
    if (t === 'indietro') { res.prev = a; }
  });
  return res;
}

// Clicks a pager link after the usual pause (unless the user pressed "Stop").
function bookClickLater(el, msg) {
  bookSetStatus(msg + ' - click "Stop" to abort.');
  setTimeout(function () {
    if (!bookLoad()) { return; }
    var input = document.forms['primoForm'].elements['txtCodiSogg'];
    if (input) { input.value = ''; }             // never leave a matriculation in the form while paging
    el.click();
  }, BOOK_DELAY_MS);
}

// Reads the booked list page by page into state.scan = {matriculation: times listed}.
// Returns true when every page has been read; false while it is moving to another page.
function bookScanStep(state) {
  var pg = bookPager();
  if (!state.scanStarted) {                      // first go back to page 1
    if (pg.page > 1 && pg.prev && state.rewinds < 50) {
      state.rewinds++;
      bookSave(state);
      bookClickLater(pg.prev, 'Going back to page 1 of the booked list');
      return false;
    }
    state.scanStarted = true; state.scan = {}; state.lastPage = 0;
  }
  if (pg.page === state.lastPage) {
    bookAbort(state, 'The booked list did not change page (stuck on page ' + pg.page + '). Stopped.');
    return false;
  }
  state.lastPage = pg.page;
  state.pagesSeen = pg.total;
  bookVisibleBooked().forEach(function (m) { state.scan[m] = (state.scan[m] || 0) + 1; });
  bookSave(state);
  if (pg.next) {
    bookClickLater(pg.next, 'Reading the booked list: page ' + pg.page + ' of ' + pg.total);
    return false;
  }
  return true;
}

// ---- reports ---------------------------------------------------------------
function bookWhy(state, m) {
  return m + (state.warned && state.warned[m] ? ' (exam not in the study plan of the course(s) tried)' : '') +
             (state.notes && state.notes[m] ? ' [' + state.notes[m] + ']' : '');
}

function bookEnd(reason, lines) {
  var msg = reason + '\n' + lines.join('\n');
  console.log(msg);
  bookSave(null);
  bookSetStatus(msg.replace(/\n/g, ' | '));
  alert(msg);
}

// The run stops before the final verification (user pressed Stop, unexpected page...).
function bookAbort(state, reason) {
  var submitted = [], refused = [];
  Object.keys(state.results || {}).forEach(function (m) {
    if (state.results[m] === 'failed') { refused.push(bookWhy(state, m)); } else { submitted.push(m); }
  });
  var left = Math.max(0, (state.todo ? state.todo.length : 0) - state.pos);
  bookEnd(reason, [
    'Submitted (not verified): ' + submitted.length,
    'Refused by Infostud: ' + refused.length + (refused.length ? ' -> ' + refused.join(', ') : ''),
    'Not processed: ' + left,
    'The list of booked students was NOT re-checked: look at it before running again.'
  ]);
}

// Final report, based on a fresh read of the WHOLE booked list.
function bookVerified(state) {
  var listed = state.scan, booked = [], missing = [], dups = [];
  state.todo.forEach(function (m) { if (listed[m]) { booked.push(m); } else { missing.push(bookWhy(state, m)); } });
  Object.keys(listed).forEach(function (m) { if (listed[m] > 1) { dups.push(m); } });
  bookEnd('Done (checked on all ' + state.pagesSeen + ' pages of the booked list).', [
    'Booked now: ' + booked.length,
    'Already booked before: ' + (state.queue.length - state.todo.length),
    'NOT booked: ' + missing.length + (missing.length ? ' -> ' + missing.join(', ') : ''),
    'Students in the booked list now: ' + Object.keys(listed).length +
      (dups.length ? '\nDUPLICATE bookings: ' + dups.join(', ') : '')
  ]);
}

// ---- booking ---------------------------------------------------------------
function bookParseDMY(s) {
  var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec((s || '').trim());
  return m ? new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])) : null;
}

function bookFormatDMY(d) {
  return String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear();
}

// Latest booking date Infostud accepts for this appeal: the page rejects dates after
// today and after the end of the appeal, and bookings must fall in the booking window.
// So: the earliest of today, end of the booking window and end of the appeal.
function bookAutoDate() {
  var f = document.forms['primoForm'].elements;
  var now = new Date();
  var best = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  ['txtDataFinePren', 'txtDataFineAppe'].forEach(function (name) {
    var d = f[name] ? bookParseDMY(f[name].value) : null;
    if (d && d < best) { best = d; }
  });
  return bookFormatDMY(best);
}

// One "Prenota" link per course of study (CodiCorsStud) the exam belongs to.
function bookCourses() {
  var out = [];
  document.querySelectorAll('#appelli a[href*="inserisci("]').forEach(function (a) {
    var m = /CodiCorsStud=(\d+)/.exec(a.getAttribute('href'));
    if (!m) { return; }
    var tr = a.closest('tr');
    var label = (tr && tr.cells[0]) ? tr.cells[0].textContent.trim() : m[1];
    out.push({code: m[1], label: label, link: a});
  });
  return out;
}

// Returns the value of the "modalita' di svolgimento" radio to use: '' when the
// page does not require it, null when it is required but cannot be decided.
function bookModalita() {
  var list = document.getElementById('hListaSvolgimento');
  if (!list || !(Number(list.value) > 0)) { return ''; }
  var radios = Array.prototype.slice.call(document.getElementsByName('rModalita'));
  var checked = radios.filter(function (r) { return r.checked; })[0];
  if (checked) { return checked.value; }
  if (radios.length === 1) { return radios[0].value; }
  return null;
}

// Fills the form for one student and clicks the "Prenota" link of the given course.
function bookSubmit(state, matriculation, courseCode) {
  var courses = bookCourses();
  var course = courses.filter(function (c) { return c.code === courseCode; })[0];
  if (!course) {
    bookAbort(state, 'Could not find the "Prenota" link for course ' + courseCode + '.');
    return;
  }
  var f = document.forms['primoForm'].elements;
  f['txtCodiSogg'].value = matriculation;

  // The page prefills today, which Infostud rejects when the appeal is in the past.
  var date = state.date.split('/');
  f['giorno'].value = date[0];
  f['mese'].value = date[1];
  f['anno'].value = date[2];
  if (state.modalita) {
    Array.prototype.forEach.call(document.getElementsByName('rModalita'), function (r) {
      r.checked = (r.value === state.modalita);
    });
  }

  state.pending = matriculation;
  bookSave(state);
  bookSetStatus('Booking ' + matriculation + ' (' + (state.pos + 1) + '/' + state.todo.length +
                ', course ' + courseCode + ')...');
  course.link.click();      // runs inserisci(...), which submits the form and reloads the page

  // If the page is still here shortly after, inserisci() rejected the input
  // client-side (no reload happened): stop instead of waiting forever.
  setTimeout(function () {
    if (bookLoad()) {
      bookAbort(state, 'The form was not accepted for ' + matriculation + ' (check the alert icons next to the date/matriculation fields). Stopped.');
    }
  }, 5000);
}

// Runs on every page load while a booking run is active.
// phases: 'scan0' read the booked list -> 'book' one student at a time -> 'verify' read the list again
function bookStep() {
  var state = bookLoad();
  if (!state) { return; }

  var courses = bookCourses();
  if (!courses.length) {
    // Not the booking page: the result of a submission (e.g. the warning "Inserire ugualmente
    // la prenotazione?"). Go back WITHOUT confirming: click "Chiudi" first, then (if that does
    // not bring us back) open the booking URL. Back on the booking page, a warning means this
    // course of study is refused for the student, so the next course is tried.
    if (state.pending && state.returned < 2) {
      if (state.returned === 0) {
        var text = bookPageText();
        if (text.indexOf('Inserire ugualmente') !== -1) {
          state.warned[state.pending] = true; state.rej = true;
        } else {
          state.rej = false; state.notes[state.pending] = text.substring(0, 160);
        }
      }
      var chiudi = (state.returned === 0) ? bookFindChiudi() : null;
      state.returned = chiudi ? 1 : 2;
      bookSave(state);
      bookSetStatus('Result page for ' + state.pending + (state.rej ? ' (warning: not confirming)' : '') +
                    ' - going back to the booking page...');
      setTimeout(function () {
        if (!bookLoad()) { return; }                    // user pressed Stop
        if (chiudi) { chiudi.click(); } else { bookNavigate(state.url); }
      }, BOOK_DELAY_MS);
      return;
    }
    bookAbort(state, 'Unexpected page: "' + bookPageText().substring(0, 250) + '". Stopped.');
    return;
  }
  if (state.returned) { state.returned = 0; bookSave(state); }   // back on the booking page

  // Phases 1 and 3: read the whole list of booked students.
  if (state.phase === 'scan0' || state.phase === 'verify') {
    if (!bookScanStep(state)) { return; }
    if (state.phase === 'verify') { bookVerified(state); return; }

    state.seen = state.scan;
    state.todo = state.queue.filter(function (m) { return !state.seen[m]; });
    var dups = Object.keys(state.seen).filter(function (m) { return state.seen[m] > 1; });
    if (!state.todo.length) {
      bookEnd('Nothing to do.', ['The CSV has ' + state.queue.length + ' students, all already in the booked list (' +
              Object.keys(state.seen).length + ' students on ' + state.pagesSeen + ' pages).']);
      return;
    }
    var ok = confirm('The booked list has ' + Object.keys(state.seen).length + ' students (' + state.pagesSeen + ' pages)' +
                     (dups.length ? ', with DUPLICATES: ' + dups.join(', ') : '') +
                     '.\nThe CSV has ' + state.queue.length + ' students, ' + (state.queue.length - state.todo.length) +
                     ' already booked.\nBooking date: ' + state.date +
                     '\nBook these ' + state.todo.length + ' students?\n\n' + state.todo.join(', '));
    if (!ok) { bookSave(null); bookSetStatus('Cancelled: nothing was booked.'); return; }
    state.phase = 'book'; state.pos = 0;
    bookSave(state);
  }

  // Phase 2: book one student at a time.
  // 1) Outcome of the submission made before the reload.
  if (state.pending) {
    if (state.rej) {                         // Infostud warned: this course of study is not the right one
      state.rej = false;
      if (state.attempt + 1 < state.order.length) {
        state.attempt++;                     // try the next course of study
        bookSubmit(state, state.pending, state.order[state.attempt]);
        return;
      }
      state.results[state.pending] = 'failed';
    } else {                                 // no warning: the booking was accepted (verified at the end)
      state.results[state.pending] = bookVisibleBooked().indexOf(state.pending) !== -1 ? 'booked' : 'submitted';
      state.lastGood = state.order[state.attempt];
      state.seen[state.pending] = 1;
    }
    state.pending = null; state.attempt = 0; state.pos++;
    bookSave(state);
  }

  // 2) Next student still to be booked.
  if (state.pos < state.todo.length) {
    var m = state.todo[state.pos];
    var codes = (state.course === 'auto') ? courses.map(function (c) { return c.code; }) : [state.course];
    var first = codes.indexOf(state.lastGood);   // start from the course that worked last time
    if (first > 0) { codes = codes.slice(first).concat(codes.slice(0, first)); }
    state.order = codes; state.attempt = 0;
    bookSave(state);
    bookSetStatus('Next: ' + m + ' (' + (state.pos + 1) + '/' + state.todo.length + ') - click "Stop" to abort.');
    setTimeout(function () {
      if (bookLoad()) { bookSubmit(state, m, state.order[0]); }   // null = user pressed Stop
    }, BOOK_DELAY_MS);
    return;
  }

  // 3) All submitted: read the booked list again to check who is really booked.
  state.phase = 'verify'; state.scanStarted = false; state.rewinds = 0;
  bookSave(state);
  bookStep();
}

function bookStart() {
  var file = document.getElementById('bookCsvInput').files[0];
  if (!file) { alert('Please select a CSV file.'); return; }

  var modalita = bookModalita();
  if (modalita === null) {
    alert('Select the "Modalita` svolgimento esame" first (more than one option).');
    return;
  }

  var reader = new FileReader();
  reader.onload = function (e) {
    var all = bookParseMatriculations(e.target.result);
    if (!all.length) { alert('No matriculation found in the CSV (first column).'); return; }
    var date = document.getElementById('bookDate').value.trim() || bookAutoDate();
    if (!bookParseDMY(date)) {
      alert('Invalid booking date "' + date + '": use DD/MM/YYYY.');
      return;
    }
    bookSave({queue: all, phase: 'scan0', scanStarted: false, scan: {}, lastPage: 0, rewinds: 0, pagesSeen: 1,
              seen: {}, todo: [], pos: 0, pending: null, attempt: 0, order: [], rej: false,
              results: {}, warned: {}, notes: {}, lastGood: null,
              course: document.getElementById('bookCourse').value, modalita: modalita, date: date,
              url: bookBaseUrl(), returned: 0});
    bookStep();
  };
  reader.readAsText(file);
}

function initBooking() {
  var form = document.forms['primoForm'];
  if (!form) { return; }

  var panel = document.createElement('fieldset');
  panel.id = 'bookPanel';
  var legend = document.createElement('legend');
  legend.textContent = 'Book students from CSV';
  panel.appendChild(legend);

  var p1 = document.createElement('p');
  var file = document.createElement('input');
  file.type = 'file'; file.id = 'bookCsvInput';
  p1.appendChild(file);
  panel.appendChild(p1);

  var p2 = document.createElement('p');
  p2.appendChild(document.createTextNode('Course of study: '));
  var sel = document.createElement('select');
  sel.id = 'bookCourse';
  sel.style.maxWidth = '100%';
  var auto = document.createElement('option');
  auto.value = 'auto';
  auto.textContent = 'Auto (try each course until the student is booked)';
  sel.appendChild(auto);
  bookCourses().forEach(function (c) {
    var o = document.createElement('option');
    o.value = c.code;
    // full name, with the course code first (the two courses often differ only at the end)
    o.textContent = c.code + ' - ' + c.label.replace(/\s*\(codice:\s*\d+\)\s*$/, '');
    sel.appendChild(o);
  });
  p2.appendChild(sel);
  panel.appendChild(p2);

  var p2b = document.createElement('p');
  p2b.appendChild(document.createTextNode('Booking date (DD/MM/YYYY), empty = latest allowed for this appeal: '));
  var dateInput = document.createElement('input');
  dateInput.type = 'text'; dateInput.id = 'bookDate'; dateInput.size = 12;
  dateInput.placeholder = bookAutoDate();
  p2b.appendChild(dateInput);
  panel.appendChild(p2b);

  var p3 = document.createElement('p');
  var start = document.createElement('a');
  start.href = '#'; start.textContent = 'Book the CSV students that are not booked yet';
  start.addEventListener('click', function (ev) { ev.preventDefault(); bookStart(); });
  var stop = document.createElement('a');
  stop.href = '#'; stop.textContent = 'Stop';
  stop.style.marginLeft = '2em';
  stop.addEventListener('click', function (ev) {
    ev.preventDefault();
    var s = bookLoad();
    if (s) { bookAbort(s, 'Stopped by user.'); }
  });
  p3.appendChild(start); p3.appendChild(stop);
  panel.appendChild(p3);

  var status = document.createElement('p');
  status.id = 'bookStatus';
  panel.appendChild(status);

  form.parentNode.insertBefore(panel, form);   // outside the form: not submitted with it

  bookStep();                                  // continue a run interrupted by the page reload
}

$(document).ready(function() {
  if (location.pathname.indexOf('PrenotazioneEsame') !== -1) {
    initBooking();
    return;
  }

  // A booking run is active but "Chiudi" took us to another page (e.g. the appeals list):
  // go back to the booking page once; if that does not work, drop the run.
  var run = bookLoad();
  if (run && run.pending) {
    if (run.returned < 2) {
      run.returned = 2;
      bookSave(run);
      setTimeout(function () { if (bookLoad()) { bookNavigate(run.url); } }, BOOK_DELAY_MS);
    } else {
      bookSave(null);
    }
    return;
  }

  var myHTML = "<p><input type='file' id='csvFileInput'/> <a href='javascript:void(0);' onclick='event.preventDefault(); loadCSV(0)'>Load CSV</a></p>";
  myHTML += "<p>IGNORE MISSING students from csv file: <input type='checkbox' checked='checked' id='ignore_missing' name='ignore_missing'></p>";
  myHTML += "<p><a href='javascript:void(0);' onclick='event.preventDefault(); loadCSV(1)'>Assign absent (A) students without a date to date:</a> <input type='date' id='examdate0' name='examdate0'></p>";
  myHTML += "<p><a href='javascript:void(0);' onclick='event.preventDefault(); loadCSV(2)'>Assign absent (A) students without a date to today</a></p>";
  myHTML += "<p><a href='javascript:void(0);' onclick='event.preventDefault(); loadCSV(3)'>Assign all (present/A/R) students without a date to date:</a> <input type='date' id='examdate1' name='examdate1'></p>";
  myHTML += "<p><a href='javascript:void(0);' onclick='event.preventDefault(); loadCSV(4)'>Assign all (present/A/R) students without a date to today</a></p>";
  myHTML += "<p><a href='javascript:void(0);' onclick='event.preventDefault(); setCheckedToR()'>Assign all checked students the status \"R\"</a></p>";
  myHTML += "<p><a href='javascript:void(0);' onclick='event.preventDefault(); setUncheckedToR()'>Assign all unchecked students the status \"R\"</a></p>";
  myHTML += "<p><a href=\"javascript:vaiParametriMIO('VerbalizzazioneEsame.jsp','4','1','1','n')\">Go to next page!</a>";
  $(myHTML).insertAfter("h1:contains('Caricamento esiti')");

function loadCSV(mode) {
  var fileInput = document.getElementById('csvFileInput');
  var file = fileInput.files[0];

  if (file) {
    var reader = new FileReader();
    
    reader.onload = function(e) {
      var csvData = e.target.result;
      processData(csvData, mode);
    };

    reader.readAsText(file);
  } else {
    alert('Please select a CSV file.');
  }
}

function getStudentResult(csvData, matriculation) {
    var rows = csvData.split('\n');
    var header = rows[0].replaceAll('\t',',').replaceAll(';',',').split(',');
    for (var i = 1; i < rows.length; i++) {
    var cells = rows[i].replace('\r', '').replace('\n', '').replaceAll('\t',',').replaceAll(';',',').split(',');
    // Process the data as needed
        if (matriculation == Number(cells[0])){
            if (cells[5] != ""){
                return cells[4] + " " + cells[5];
            } else {
                return cells[4] + " //";
            }
        }
    // console.log('Row ' + i + ':', cells);
    }
    console.log("I could not find ", matriculation, "in the csv file");
    return "M //";  // AS - missing students are ignored instead than Absent
}

function setCheckedToR() {
    var i;
  for (i = 0; ; i++) {
    var studentId = "tdStud" + i;
    var student   = $(studentId);
    var gradeId   = "voto" + i;
    var grade     = $(gradeId);
    var stateId   = "selStato" + i;
    var state     = $(stateId);
    var day       = $("giorno" + i);
    var month     = $("mese" + i);
    var year      = $("anno" + i);
    var check     = $("Check" + i);
    var ignore    = $("ignore_missing");
    var date;

    if (student) {
        var matriculation = Number(student.textContent.substring(student.textContent.lastIndexOf(" ") + 1));
        console.log("found student ", matriculation, " checked ", check.checked);
        if (check.checked) {
            state.value = 3;
        }
    } else {
      // Break the loop if a row with the current ID doesn't exist
      break;
    }
  }
}

function setUncheckedToR() {
    var i;
  for (i = 0; ; i++) {
    var studentId = "tdStud" + i;
    var student   = $(studentId);
    var gradeId   = "voto" + i;
    var grade     = $(gradeId);
    var stateId   = "selStato" + i;
    var state     = $(stateId);
    var day       = $("giorno" + i);
    var month     = $("mese" + i);
    var year      = $("anno" + i);
    var check     = $("Check" + i);
    var ignore    = $("ignore_missing");
    var date;

    if (student) {
        var matriculation = Number(student.textContent.substring(student.textContent.lastIndexOf(" ") + 1));
        console.log("found student ", matriculation, " checked ", check.checked);
        if (!check.checked) {
            state.value = 3;
        }
    } else {
      // Break the loop if a row with the current ID doesn't exist
      break;
    }
  }
}

function processData(csvData, mode) {

  var i;
  for (i = 0; ; i++) {
    var studentId = "tdStud" + i;
    var student   = $(studentId);
    var gradeId   = "voto" + i;
    var grade     = $(gradeId);
    var stateId   = "selStato" + i;
    var state     = $(stateId);
    var day       = $("giorno" + i);
    var month     = $("mese" + i);
    var year      = $("anno" + i);
    var check     = $("Check" + i);
    var ignore    = $("ignore_missing");
    var date;

    if (student) {
        var matriculation = Number(student.textContent.substring(student.textContent.lastIndexOf(" ") + 1));
        if (state.type != "hidden"){
            var result = getStudentResult(csvData, matriculation);
            if (result[0] == "M") {     // missing
                if (ignore.checked) {
                    grade.value = ""
                    state.value = "1";
                    check.checked = false;
                } else {
                    grade.value = "A"
                    state.value = "2";
                    check.checked = true;
                }
            }
            else if (result[0] == "A"){ // absent
                // grade.value = "A"
                state.value = "2";
                check.checked = true;
            }
            else if (result[0] == "R"){ // did not accept the grade
                // grade.value = "R"
                state.value = "3";
                check.checked = true;
            }
            else if (result[0] == "B"){ // insufficient
                grade.value = "17";     // 17 = FAILED (BOCCIATO)
                state.value = "1";
                check.checked = true;
            }
            else if ((result.substring(0, result.lastIndexOf(" ")) == "30+L") ||
                     (result[0] == "L")){ // 30 cum laude
                grade.value = "31";     // 31 = 30 cum laude
                state.value = "1";
                check.checked = true;
            } else {                    // grade
                grade.value = result.substring(0, result.lastIndexOf(" "));
                state.value = "1";
                check.checked = true;
            }
            var result_date = result.split(" ")[1];
            if (result_date != "//"){
                if (mode == 0){
                    date = result_date.split("/");
                    if (result_date != "//"){
                        day.value = date[0];
                        month.value = date[1];
                        year.value = date[2];
                    }
                }
            } else {
                if (((result[0] == "A") && (mode == 1)) || (mode == 3)){
                    if (mode ==1){
                        date = $("examdate0").value.split("-");
                    }
                    if (mode ==3){
                        date = $("examdate1").value.split("-");
                    }
                    day.value = date[2];
                    month.value = date[1];
                    year.value = date[0];
                } else {
                    if (((result[0] == "A") && (mode == 2)) || (mode == 4)){
                        var today = new Date();
                        var dd = String(today.getDate()).padStart(2, '0');
                        var mm = String(today.getMonth() + 1).padStart(2, '0'); //January is 0!
                        var yyyy = today.getFullYear();
                        day.value = dd;
                        month.value = mm;
                        year.value = yyyy;
                    }
                }
            }
        }else{
            console.log(matriculation, " is already recorded");
        }
    } else {
      // Break the loop if a row with the current ID doesn't exist
      break;
    }
  }
}
  function addDOMScriptNode (funcText, funcSrcUrl, funcToRun) {
  var scriptNode = document.createElement('script');
  scriptNode.type = "text/javascript";

  if (funcText) {
    scriptNode.textContent = funcText;
  } else if (funcSrcUrl) {
    scriptNode.src = funcSrcUrl;
  } else if (funcToRun) {
    scriptNode.textContent = funcToRun.toString();
  }

  var target = document.getElementsByTagName('head')[0] || document.body || document.documentElement;
  target.appendChild(scriptNode);
}

  addDOMScriptNode(null, null, loadCSV);
  addDOMScriptNode(null, null, processData);
  addDOMScriptNode(null, null, getStudentResult);
  addDOMScriptNode(null, null, setCheckedToR);
  addDOMScriptNode(null, null, setUncheckedToR);

  // -------------------------------------------------------------------------
  // Sopprime il confirm() di vaiParametriMIO sui link "Avanti"/"Indietro".
  //
  // Il sito chiede: "Cambiando la pagina le eventuali selezioni effettuate
  // andranno perse. Continuare?" - e naviga solo se si accetta.
  //
  // Va iniettato NEL MONDO DELLA PAGINA (dove vive vaiParametriMIO), non nel
  // sandbox di Tampermonkey: per questo si usa addDOMScriptNode.
  //
  // Il codice e' passato come STRINGA e avvolto in una IIFE ( ... )(), perche'
  // uno <script> il cui contenuto inizia con "function" verrebbe solo
  // DEFINITO, non eseguito. La IIFE lo esegue subito.
  //
  // Si intercetta SOLO quel messaggio: ogni altro confirm() della pagina resta
  // attivo, cosi' una futura conferma su un'azione distruttiva non viene
  // accettata in automatico.
  // -------------------------------------------------------------------------
  addDOMScriptNode(
    "(function () {" +
    "  var orig = window.confirm;" +
    "  window.confirm = function (msg) {" +
    "    if (typeof msg === 'string' && msg.indexOf('Cambiando la pagina') !== -1) {" +
    "      return true;" +
    "    }" +
    "    return orig.apply(window, arguments);" +
    "  };" +
    "})();"
  );

});
