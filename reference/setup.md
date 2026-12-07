# התקנה לפי מערכת הפעלה

`doctor.mjs --install` עושה הכול לבד ב-Mac עם Homebrew. בשאר המקרים, לפי הטבלה. אחרי כל התקנה מריצים שוב `node scripts/doctor.mjs` עד READY.

| רכיב | Mac | Windows | Linux |
|---|---|---|---|
| Node 22+ | `brew install node` | nodejs.org (LTS) | nodejs.org / nvm |
| ffmpeg | `brew install ffmpeg` | `winget install Gyan.FFmpeg` | `sudo apt install ffmpeg` |
| HyperFrames + צלילים | `npx skills add heygen-com/hyperframes -g -a claude-code` | אותו דבר | אותו דבר |
| whisper.cpp | `brew install whisper-cpp` | קובץ ההרצה מ-github.com/ggml-org/whisper.cpp/releases, ו-`whisper-cli.exe` ב-PATH | לבנות מהמקור (cmake), `whisper-cli` ב-PATH |
| המודל העברי | `doctor.mjs --install` (כל מערכת) | אותו דבר | אותו דבר |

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

macOS (Apple Silicon), Node 24, ffmpeg 7, HyperFrames 0.10.20, whisper.cpp מ-Homebrew. ב-Windows ו-Linux ההוראות נכונות לפי התיעוד של כל כלי, אבל הסקיל לא הורץ שם מקצה לקצה.
