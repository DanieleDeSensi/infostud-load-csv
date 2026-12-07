Enters verbalization data into the Sapienza Infostud crappy system, saving your time and mental health.
Just add it through Tampermonkey, then select "Browse" and "Load CSV" in the UI.
The csv format is the following:

`matriculation, name, surname, email, grade (R = rinuncia, B = bocciato, L = 30 e lode, A = assente [optional]), date (DD/MM/YYYY) [optional]`

Note the order of `matriculation, name, surname, email, ` follows the **export of the spreadsheet from Infostud** so you can use that to 
create the initial CSV.

so create a CSV file as:

| Matriculation | Name  | Surname | Email                     | Grade | Date       |
|---------------|-------|---------|---------------------------|-------|------------|
| 12345         | John  | Doe     | john.doe@example.com      | A     | 10/02/2024 |
| 67890         | Jane  | Smith   | jane.smith@example.com    | R     | 05/02/2024 |
| 24680         | Alice | Johnson | alice.johnson@example.com | B     | 08/02/2024 |
| 13579         | Bob   | Brown   | bob.brown@example.com     | 28    |            |
| 246810        | Joe   | Fish    | joe.fish@example.com      | 30+L  |            |
| 2310109       | Ann   | Harbor  | ann.harbor@example.com    | L     |            |

**NOTE:** you can select if students missing in the file should be ignored (default) or marked "A"bsent

## Booking students that are not booked ("Prenota")

On the booking page (appeals list → **Prenota**, i.e. `PrenotazioneEsame.jsp`) the script adds a
*Book students from CSV* box. It uses the same CSV as above (only the first column, the matriculation, is used):

1. Select the CSV file.
2. Choose the course of study. **Auto** (default) tries each course listed on the page until the student is booked;
   or pick one course explicitly.
3. Click *Book the CSV students that are not booked yet*. The script first reads the **whole** list of booked
   students (Infostud shows it 30 at a time, so it pages through "Indietro"/"Avanti"), then lists the students it is
   about to book and asks for confirmation. Students already booked, on any page, are skipped.
4. Infostud books one student per page load, so the page reloads after every student. At the end the script reads
   the booked list again and reports who is really booked, who is not, and any duplicate bookings.
   Click *Stop* to abort.

The booking date is computed automatically as the latest date Infostud accepts for the appeal: the earliest of
today, the end of the booking window and the end of the appeal (Infostud pre-fills today, which is rejected for
past appeals). You can type a different `DD/MM/YYYY` date in the *Booking date* field. If Infostud answers "Insegnamento dell'appello appartenente a un corso diverso da quello di iscrizione… Inserire
ugualmente la prenotazione?", the script **never confirms**: it clicks *Chiudi*, goes back to the booking page and
tries the next course. Students that could not be booked in any course
(e.g. wrong matriculation, not enrolled) are listed in the final summary.

Enjoy!
