# Dumyum Corporate Orders

Node.js + Express + MongoDB (Atlas free M0). No build step. Built for Render's free plan.

## Why this setup
Render's free web service has a temporary disk (wiped on restart/deploy), so data and uploaded documents are kept in MongoDB Atlas.
Documents (PO, invoice, stamped invoice) are stored in the `documents` collection, max 5 MB each.

## Deploy
1. **MongoDB Atlas** (cloud.mongodb.com): create a free M0 cluster.
   - Database Access: add a user with a password (read and write to any database).
   - Network Access: add IP `0.0.0.0/0` (Render's free plan has no fixed IP).
   - Connect > Drivers: copy the connection string, replace `<password>` with the user's password.
2. Push this folder to a GitHub repo.
3. **Render**: New > Web Service > the repo. Build `npm install`, Start `node server.js`, Instance type Free.
4. Environment variables on Render:
   - `MONGODB_URI` = your Atlas connection string
   - `APP_USER` = shared username
   - `APP_PASSWORD` = shared password
   - `SESSION_SECRET` = any long random text
   - `NODE_ENV` = `production`
   - `DB_NAME` = optional, defaults to `dumyum`
5. Open the Render URL. Collections, indexes and the 22 products are created automatically on first start.

## Good to know
- Free Render apps sleep after 15 min idle (first visit then takes 30-60 s). Ping `https://YOUR-APP.onrender.com/health` every 5 min with a free UptimeRobot monitor to avoid it.
- Atlas M0 gives 512 MB, roughly 1,500+ documents. Atlas free clusters are not deleted for age, but may pause after long inactivity; resume from the Atlas dashboard.

## Run locally
```
npm install
MONGODB_URI=mongodb://localhost:27017 APP_PASSWORD=test npm start
```
