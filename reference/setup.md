# התקנה לפי מערכת הפעלה

`doctor.mjs --install` עושה הכול לבד ב-Mac עם Homebrew וב-Windows עם winget. ב-Linux, לפי הטבלה. אחרי כל התקנה מריצים שוב `node scripts/doctor.mjs` עד READY. מי עושה מה (הטרמינל, הדפדפן, שליטה במחשב): `reference/hands.md`.

| רכיב | Mac | Windows | Linux |
|---|---|---|---|
| Node 22+ | `brew install node` | `winget install OpenJS.NodeJS.LTS` (קלוד מריץ) | nodejs.org / nvm |
| ffmpeg | `brew install ffmpeg` | `winget install Gyan.FFmpeg` (אוטומטי) | `sudo apt install ffmpeg` |
| HyperFrames + צלילים | `npx skills add heygen-com/hyperframes -g -a claude-code` | אותו דבר | אותו דבר |
| whisper.cpp | `brew install whisper-cpp` | אוטומטי: גרסה b5907 מ-github.com/ggml-org/whisper.cpp, נבדקת מול sha256, נפרסת ב-`~/.social-edit/bin`; ואם חסר, גם Visual C++ Runtime דרך winget | לבנות מהמקור (cmake), `whisper-cli` ב-PATH |
| המודל העברי | `doctor.mjs --install` (כל מערכת) | אותו דבר | אותו דבר |

## Windows: מה קורה מאחורי הקלעים

- **winget** מגיע עם Windows 10/11 (App Installer). אם הוא חסר: Microsoft Store, ‏App Installer.
- **PATH:** מה ש-winget מתקין נכנס ל-PATH רק בטרמינל חדש. הסקריפטים מוסיפים לבד את התיקיות של winget, של Node ושל whisper (`scripts/env.mjs`), כך שאין צורך לפתוח טרמינל מחדש.
- **whisper.cpp:** ב-x64 הגרסה עם OpenBLAS (כ-22MB, מהירה יותר על מעבד), ב-ARM הגרסה הרגילה (כ-5MB). אם הקובץ שירד לא תואם את טביעת האצבע הקבועה, הוא נמחק ולא נפרס.
- **Visual C++ Runtime:** הקבצים של whisper.cpp צריכים אותו. ברוב המחשבים הוא כבר קיים. אם לא, ה-doctor מתקין אותו דרך winget, ו-Windows שואל אם לאפשר.
- **הטרמינל של Claude Code ב-Windows** הוא Git Bash. פקודות `node`, ‏`find` ו-`start` עובדות בו כרגיל.

## המודל העברי

- המקור: `huggingface.co/ivrit-ai/whisper-large-v3-turbo-ggml` (קובץ `ggml-model.bin`, כ-1.6GB, Apache-2.0).
- נשמר ב-`~/.social-edit/models/ggml-ivrit-large-v3-turbo.bin`. אפשר לשנות מיקום עם משתנה הסביבה `SOCIAL_EDIT_HOME`.
- אם המודל כבר קיים אצלך במקום אחר: קישור (`ln -s`) לנתיב הזה חוסך הורדה.
- למה המודל הזה ולא whisper רגיל: הוא אומן על עברית, והשגיאות בשמות ובסלנג יורדות דרמטית. ריצה מקומית: בערך 3 שניות לכל 8 שניות אודיו ב-Apple Silicon.

## ה-MCP של HyperFrames

יש MCP רשמי, אבל מתוך Claude Code הכלים שמרכיבים ומרנדרים בו לא פעילים. הסקיל עובד עם ה-CLI המקומי (`npx hyperframes`), שהוא גם חינמי ופרטי (הסרטון לא יוצא מהמחשב). ה-MCP מתאים לעבודה מ-claude.ai בדפדפן.

## אינטרנט

צריך חיבור בהתקנה, בפעם הראשונה שמפרידים את האדם מהרקע (HyperFrames מוריד מודל קטן), ובכל בנייה ורינדור: ספריית האנימציה GSAP נטענת מהרשת. הסרטון לא נשלח לשום מקום.

## פרטיות

הכול רץ מקומית: התמלול, ההפרדה של האדם מהרקע, הרינדור. `HYPERFRAMES_NO_TELEMETRY=1` מכבה את שליחת הנתונים הסטטיסטיים של HyperFrames, והסקריפטים מגדירים אותו בעצמם.

## נבדק על

macOS (Apple Silicon), Node 24, ffmpeg 7, HyperFrames 0.10.20, whisper.cpp מ-Homebrew. ב-Windows נבדקו על המק: ההורדה של whisper.cpp, ההתאמה ל-sha256, הפריסה, ורשימת התלויות של הקובץ. הסקיל עצמו לא הורץ על Windows ועל Linux מקצה לקצה.
