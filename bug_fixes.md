# MacroMaster Bug Fixes
| # | Açıklama | Satır | Eski Kod | Yeni Kod | Test |
|---|---|---|---|---|---|
| 1 | getElementName öncelik | 66-67 | placeholder > aria-label | aria-label > placeholder | ✅ node--check |
| 2 | onDblClickCapture koordinat | 151-158 | last.x/y < 5px | last.pageX/pageY < 10px | ✅ node--check |
| 3 | simulateClick contextmenu preventDefault | 422-427 | no preventDefault | ctxEvt.preventDefault() added | ✅ node--check |
| 4 | saveMacros localStorage quota | 44-50 | basit setItem | try/catch + oldest macro silme | ✅ node--check |
| 5 | onBlurCapture focusout support | 189-195 | sadece blur eventi | blur + focusout support eklendi | ✅ node--check |
| 6 | onContextMenu preventDefault | 215-217 | Allow recording ... | e.preventDefault() added | ✅ node--check |
