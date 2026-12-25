# Our Deen

A free bilingual (English / বাংলা) Duolingo-style game to learn Islam step by step.

**Play:** https://mdtowfiqul.github.io/our-deen/

- 10 units, 59 lessons, 492 questions (multiple choice, true/false, fill-in-the-blank, matching, ordering)
- Every answer shows its explanation and a Quran/hadith reference, with a source link for deeper reading
- Lessons organised from the categories of [IslamQA.info](https://islamqa.info/en) (English, [Bengali](https://islamqa.info/bn) & [Arabic](https://islamqa.info/ar)) and [IslamQA.org](https://islamqa.org/); Unit 10 is sourced from the Arabic edition with Arabic source links
- Where the schools of thought differ, the question names the school/source it follows and links the other view ("Scholars differ" badge)
- Hearts, XP, stars, daily streak, Daily Challenge, and a 20-question Final Quiz with an Our Deen Champion certificate
- **Books tab (learning hub):** quizzes for [Our Boighar](https://mdtowfiqul.github.io/our-boighar/) books inside the same app — one Google login, book XP counts on the same leaderboards as lesson XP, Daily Challenge mixes in questions from books you have finished, deep link `?book=<slug>` opens a book's quiz directly
- **Installable PWA:** add Our Deen to your home screen; lessons and book quizzes work offline after the first load (service worker caches the app shell, `bank.json` and `books.json`)
- **Daily goal + streak freeze:** finish one lesson, book quiz or Daily Challenge a day (Bangladesh time) to keep your streak; one missed day per week is forgiven automatically
- **Review Mistakes:** questions you miss collect in a queue — answer one correctly in review (or anywhere) and it leaves the queue
- Progress is saved in your browser (localStorage); no account needed. Signed in, streak and mistake queue also sync to your account
- No human faces, no music — soft chime sounds only, with a mute toggle

All questions and explanations are written in original words, grounded in the Quran and hadith references shown with each answer. IslamQA pages are linked as sources for deeper reading; no fatwa text is copied. This game is for learning, not a fatwa — for rulings about your own situation, ask qualified scholars.

Part of the **Our Family** family of free Islamic apps and resources.

## Adding a book quiz

Book quizzes live in `books.json`. To add a newly published Boighar book, append one object to its `books` array:

```json
{
  "slug": "book-slug-on-boighar",
  "title": {"bn": "বইয়ের নাম", "en": "Book title"},
  "author": "লেখকের নাম",
  "cover": "https://mdtowfiqul.github.io/our-boighar/img/cover-book-slug-on-boighar.jpg",
  "boigharUrl": "https://mdtowfiqul.github.io/our-boighar/books/book-slug-on-boighar/",
  "questions": [
    {"q": "প্রশ্ন?", "options": ["ক", "খ", "গ", "ঘ"], "answer": 0,
     "explain": "ব্যাখ্যা", "ref": "তথ্যসূত্র"}
  ]
}
```

Questions come from the book's summary only, in simple Bengali, each with an explanation and a Quran/hadith reference. The Boighar book page links here with `https://mdtowfiqul.github.io/our-deen/?book=<slug>`. Per-book best scores are stored in Firestore under `boards/book-<slug>/entries/<uid>`; combined XP uses the existing period boards.

### Remote (series) book quizzes

Large multi-volume series are not seeded question-by-question. Add a metadata-only entry with `"remoteQuiz": true`, `"questionCount": <n>`, `"questions": []` and an optional `"series": {"slug", "title": {"bn","en"}, "order", "boigharUrl"}` (volumes sharing a series slug are grouped under one expandable series card on the Books tab). Questions are fetched at runtime from the Our Boighar API (`GET /api/quiz/<slug>`), answers are checked server-side (`POST /api/quiz/<slug>/check`, answers never ship to the browser), a stripped copy is kept in the Cache API for offline browsing/Daily, and the learner picks সব প্রশ্ন or one section — per-section boards live under `boards/book-<slug>--s<sectionIndex>/entries/<uid>`. XP is +5 per correct answer the first time a section is finished, +1 on replays. The 14-volume আল-বিদায়া ওয়ান নিহায়া series (1,710 questions) works this way.

## Deploying updates (PWA cache)

The service worker (`sw.js`) is network-first for the page and stale-while-revalidate for `app.js`, `style.css`, `bank.json` and `books.json`, so updates roll out on the next visit or two without anyone being stuck on an old version. When you change cached files, bump `CACHE_VERSION` in `sw.js` so old caches are dropped on activate.
