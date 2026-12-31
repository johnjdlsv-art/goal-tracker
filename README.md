# goal-tracker

A plain personal goal tracker: sessions, streaks, levels, food, sleep and lifting charts.

- `index.html`, `style.css`, `app.js`: the page. GitHub Pages serves it as it is, with no build step.
- `supabase.js`: supabase-js 2.121.0, unchanged apart from its source map line (MIT, Copyright (c) 2020 Supabase).
- `schema.sql`: the database table, its access rules and the function that adds a goal.
- `GOALS.md`: how to add or change a goal. This needs no code change.

To change the page, edit these files on `main` and raise the `?v=` numbers in `index.html`, so browsers fetch the new files. GitHub Pages publishes each push within a minute or two. To undo a change, revert its commit.

No goals or entries are stored here. They are in Supabase, where each person can only read and change their own rows after signing in. The key in `app.js` is Supabase's publishable key, which is meant to be public.

Open the page with `#log` at the end of its address to start on the quick log.
