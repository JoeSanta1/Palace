# Palace online

A card game for 2 to 4 players. Friends open a link, type a screen name and play together. Computer players can fill empty seats.

## Put it online (about 10 minutes, no coding)

### 1. Put these files on GitHub
1. Make a free account at **github.com**.
2. Click the **+** at the top right, then **New repository**.
3. Name it `palace`, choose **Public**, then click **Create repository**.
4. On the next page click the link **uploading an existing file**.
5. On your computer, unzip `Palace-online.zip`. Open the folder and select **everything inside it**.
6. Drag it all onto the GitHub page. Wait until every file and the `public` and `test` folders show in the list.
7. Click **Commit changes**.

### 2. Run it on Render
1. Make a free account at **render.com**. Choose **Sign in with GitHub** to keep it simple.
2. Click **New +**, then **Web Service**.
3. Pick your `palace` repository. If it isn't listed, click **Configure account** and give Render access to it.
4. Check these settings:
   - **Language:** Node
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** Free
5. Click **Create Web Service**. After 2 to 3 minutes the page says **Live** and shows your link, which looks like `https://palace-abcd.onrender.com`.

### 3. Play
1. Open your link, type a screen name and click **Create a room**.
2. Click **Copy link** and send it to your friends. They open it, type a screen name and click **Join**.
3. Pick the computer players, skill level and house rules, then click **Start game**.

## Good to know
- **Free servers go to sleep** after about 15 minutes with nobody on them. The first person to open the link then waits up to a minute while it wakes up. Open the link yourself a minute before you play.
- **Rooms live in the server's memory.** If the server restarts, current games disappear and you make a new room.
- **Dropped connections:** if a player's phone loses signal, the computer plays their turns after 12 seconds. If they come back, they get their seat back. If they closed the tab, they can rejoin with the same screen name.
- **Hidden cards stay hidden.** The server only sends each player their own cards. Opponents' hands and top cards never reach your phone.

## For later changes
- `server.js` is the game server. `engine.js` has the rules.
- `client.js`, `index.src.html` and `music.js` make the page. After editing them, run `python3 build.py` to rebuild `public/index.html`.
- `npm test` runs the automatic server checks.
