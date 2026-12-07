// ==UserScript==
// @name infostud carica CSV
// @namespace https://github.com/mauman/infostud-load-csv
// @version 0.2.1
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
var BOOK_DELAY_MS = 1500;     // pause between submissions (time to hit "Stop")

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

function bookSetStatus(text) {
  var el = document.getElementById('bookStatus');
  if (el) { el.textContent = text; }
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

// Already booked = the matriculation appears as a whole number in the list of
// booked students (div#prenota).
function bookIsBooked(matriculation) {
  var box = document.getElementById('prenota');
  var text = box ? box.textContent : '';
  return new RegExp('(^|\\D)' + matriculation + '(\\D|$)').test(text);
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

function bookFinish(state, reason) {
  var booked = [], failed = [], already = [];
  Object.keys(state.results).forEach(function (m) {
    var r = state.results[m];
    if (r === 'booked') { booked.push(m); }
    else if (r === 'already') { already.push(m); }
    else { failed.push(m + (state.warned && state.warned[m] ? ' (exam not in the study plan of the course(s) tried)' : '')); }
  });
  var msg = (reason || 'Done.') +
    '\nBooked: ' + booked.length +
    '\nAlready booked (skipped): ' + already.length +
    '\nNOT booked: ' + failed.length + (failed.length ? ' -> ' + failed.join(', ') : '') +
    ((state.queue.length - state.pos) > 0 && reason ? '\nNot processed: ' + (state.queue.length - state.pos) : '');
  console.log(msg);
  bookSave(null);
  bookSetStatus(msg.replace(/\n/g, ' | '));
  alert(msg);
}

// Fills the form for one student and clicks the "Prenota" link of the given course.
function bookSubmit(state, matriculation, courseCode) {
  var courses = bookCourses();
  var course = courses.filter(function (c) { return c.code === courseCode; })[0];
  if (!course) {
    bookFinish(state, 'Could not find the "Prenota" link for course ' + courseCode + '.');
    return;
  }
  var form = document.forms['primoForm'];
  var f = form.elements;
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
  bookSetStatus('Booking ' + matriculation + ' (' + (state.pos + 1) + '/' + state.queue.length +
                ', course ' + courseCode + ')...');
  course.link.click();      // runs inserisci(...), which submits the form and reloads the page

  // If the page is still here shortly after, inserisci() rejected the input
  // client-side (no reload happened): stop instead of waiting forever.
  setTimeout(function () {
    if (bookLoad()) {
      bookFinish(state, 'The form was not accepted for ' + matriculation + ' (check the alert icons next to the date/matriculation fields). Stopped.');
    }
  }, 5000);
}

// Runs on every load of the page while a booking run is active.
function bookStep() {
  var state = bookLoad();
  if (!state) { return; }

  var courses = bookCourses();
  if (!courses.length) {
    // Not the booking page: the result of a submission (e.g. the warning "Inserire ugualmente
    // la prenotazione?"). Go back WITHOUT confirming: click "Chiudi" first, then (if that does
    // not bring us back) open the booking URL. The booking page then checks the booked list
    // and tries the next course of study, or gives up on the student.
    if (state.pending && state.returned < 2) {
      if (bookPageText().indexOf('Inserire ugualmente') !== -1) { state.warned[state.pending] = true; }
      var chiudi = (state.returned === 0) ? bookFindChiudi() : null;
      state.returned = chiudi ? 1 : 2;
      bookSave(state);
      bookSetStatus('Result page for ' + state.pending + (state.warned[state.pending] ? ' (warning: not confirming)' : '') +
                    ' - going back to the booking page...');
      setTimeout(function () {
        if (!bookLoad()) { return; }                    // user pressed Stop
        if (chiudi) { chiudi.click(); } else { bookNavigate(state.url); }
      }, BOOK_DELAY_MS);
      return;
    }
    bookFinish(state, 'Unexpected page: "' + bookPageText().substring(0, 250) + '". Stopped.');
    return;
  }
  if (state.returned) { state.returned = 0; bookSave(state); }   // back on the booking page
  var order = (state.course === 'auto') ? courses.map(function (c) { return c.code; }) : [state.course];

  // 1) Outcome of the submission made before the reload.
  if (state.pending) {
    if (bookIsBooked(state.pending)) {
      state.results[state.pending] = 'booked';
      state.pending = null; state.attempt = 0; state.pos++;
    } else if (state.attempt + 1 < order.length) {
      state.attempt++;                     // not booked: try the next course of study
      bookSubmit(state, state.pending, order[state.attempt]);
      return;
    } else {
      state.results[state.pending] = 'failed';
      state.pending = null; state.attempt = 0; state.pos++;
    }
    bookSave(state);
  }

  // 2) Next student still to be booked.
  while (state.pos < state.queue.length) {
    var m = state.queue[state.pos];
    if (bookIsBooked(m)) {
      state.results[m] = 'already';
      state.pos++;
      continue;
    }
    bookSave(state);
    bookSetStatus('Next: ' + m + ' (' + (state.pos + 1) + '/' + state.queue.length + ') - click "Stop" to abort.');
    setTimeout(function () {
      if (bookLoad()) { bookSubmit(state, m, order[0]); }   // null = user pressed Stop
    }, BOOK_DELAY_MS);
    return;
  }
  bookFinish(state, 'Done.');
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
    var todo = all.filter(function (m) { return !bookIsBooked(m); });
    if (!todo.length) {
      alert('Nothing to do: ' + all.length + ' students in the CSV, all already booked.');
      return;
    }
    var course = document.getElementById('bookCourse').value;
    var date = document.getElementById('bookDate').value.trim() || bookAutoDate();
    if (!bookParseDMY(date)) {
      alert('Invalid booking date "' + date + '": use DD/MM/YYYY.');
      return;
    }
    var ok = confirm('The CSV has ' + all.length + ' students, ' + (all.length - todo.length) +
                     ' already booked.\nBooking date: ' + date +
                     '\nBook these ' + todo.length + ' students?\n\n' + todo.join(', '));
    if (!ok) { return; }
    bookSave({queue: todo, pos: 0, pending: null, attempt: 0, results: {},
              course: course, modalita: modalita, date: date,
              url: bookBaseUrl(), warned: {}, returned: 0});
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
    if (s) { bookFinish(s, 'Stopped by user.'); }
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
