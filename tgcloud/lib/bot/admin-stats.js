import { db } from 'sdk';
import { sql } from 'sdk/db';
import { ADMIN_USER_IDS } from '../config.js';
import { send, esc } from './ui.js';

// /stats — general usage numbers for the bot's owner. Only users in ADMIN_USER_IDS get
// an answer; for anyone else the command falls through to the normal chat help, so it
// stays invisible. Admin-only text, so it isn't translated.

export const isAdmin = (userId) => ADMIN_USER_IDS.includes(userId);

const DAY = 86400;

// Distinct users who logged anything (workout, set, food, water, weigh-in, photo)
// since `since` (unix seconds).
const ACTIVE_SQL = (since) => sql`
  SELECT count(DISTINCT user_id) AS c FROM (
    SELECT user_id FROM workouts       WHERE started_at  >= ${since}
    UNION ALL SELECT user_id FROM sets            WHERE completed_at >= ${since}
    UNION ALL SELECT user_id FROM food_logs       WHERE logged_at   >= ${since}
    UNION ALL SELECT user_id FROM water_logs      WHERE logged_at   >= ${since}
    UNION ALL SELECT user_id FROM body_weights    WHERE measured_at >= ${since}
    UNION ALL SELECT user_id FROM progress_photos WHERE created_at  >= ${since}
  ) WHERE user_id <> 0`;

const one = async (q) => (await db.get(q))?.c ?? 0;

export async function collectStats(now = Math.floor(Date.now() / 1000)) {
  const d1 = now - DAY, d7 = now - 7 * DAY, d30 = now - 30 * DAY;

  const u = await db.get(sql`
    SELECT count(*) AS total,
           sum(onboarded_at IS NOT NULL) AS onboarded,
           sum(bot_started_at IS NOT NULL) AS botStarted,
           sum(created_at >= ${d1}) AS new1,
           sum(created_at >= ${d7}) AS new7,
           sum(created_at >= ${d30}) AS new30
    FROM users`);

  const active = { d1: await one(ACTIVE_SQL(d1)), d7: await one(ACTIVE_SQL(d7)), d30: await one(ACTIVE_SQL(d30)) };

  // [label, table, timestamp column, extra condition]
  const usageRows = [
    ['🏋️ Workouts done', 'workouts', 'started_at', 'ended_at IS NOT NULL'],
    ['✅ Sets', 'sets', 'completed_at', 'completed_at IS NOT NULL'],
    ['🍽 Food logs', 'food_logs', 'logged_at', '1'],
    ['💧 Water logs', 'water_logs', 'logged_at', '1'],
    ['⚖️ Weigh-ins', 'body_weights', 'measured_at', '1'],
    ['📸 Progress photos', 'progress_photos', 'created_at', '1'],
    ['🏆 PRs', 'personal_records', 'achieved_at', '1'],
    ['🎖 Achievements', 'user_achievements', 'earned_at', '1'],
  ];
  const usage = [];
  for (const [label, table, col, cond] of usageRows) {
    const r = await db.get(
      `SELECT count(*) AS total, sum(${col} >= ${d7}) AS week, sum(${col} >= ${d1}) AS day FROM ${table} WHERE user_id <> 0 AND ${cond}`);
    usage.push({ label, total: r?.total ?? 0, week: r?.week ?? 0, day: r?.day ?? 0 });
  }

  const social = await db.get(sql`
    SELECT (SELECT count(*) FROM groups) AS groups,
           (SELECT count(*) FROM groups WHERE chat_id IS NOT NULL) AS groupChats,
           (SELECT count(DISTINCT user_id) FROM group_members) AS inGroups,
           (SELECT count(*) FROM challenges) AS challenges,
           (SELECT count(*) FROM program_enrollments WHERE ended_at IS NULL) AS programs,
           (SELECT count(*) FROM routines WHERE user_id <> 0) AS routines,
           (SELECT count(*) FROM foods WHERE user_id <> 0) AS customFoods`);

  const breakdown = (col) => db.all(
    `SELECT coalesce(${col}, '—') AS k, count(*) AS c FROM users GROUP BY 1 ORDER BY c DESC LIMIT 6`);

  return {
    users: u, active, usage, social,
    languages: await breakdown('language'),
    goals: await breakdown('goal'),
  };
}

const n = (x) => Number(x || 0).toLocaleString('en-US');
const pct = (a, b) => (b ? ` (${Math.round((a / b) * 100)}%)` : '');
const list = (rows) => rows.map((r) => `${esc(r.k)} ${n(r.c)}`).join(' · ') || '—';

export function formatStats(s) {
  const u = s.users || {};
  const lines = [
    '<b>📈 FitBro stats</b>',
    '',
    '<b>👥 Users</b>',
    `Total: <b>${n(u.total)}</b>`,
    `Finished setup: ${n(u.onboarded)}${pct(u.onboarded, u.total)}`,
    `Started the bot: ${n(u.botStarted)}${pct(u.botStarted, u.total)}`,
    `New: ${n(u.new1)} today · ${n(u.new7)} 7d · ${n(u.new30)} 30d`,
    '',
    '<b>🔥 Active users</b> (logged anything)',
    `24h: <b>${n(s.active.d1)}</b> · 7d: <b>${n(s.active.d7)}</b> · 30d: <b>${n(s.active.d30)}</b>`,
    '',
    '<b>📊 Usage</b> (total · 7d · 24h)',
    ...s.usage.map((r) => `${r.label}: ${n(r.total)} · ${n(r.week)} · ${n(r.day)}`),
    '',
    '<b>🤝 Social & plans</b>',
    `Groups: ${n(s.social?.groups)} (${n(s.social?.groupChats)} linked to chats) · members: ${n(s.social?.inGroups)}`,
    `Challenges: ${n(s.social?.challenges)} · active programs: ${n(s.social?.programs)}`,
    `Routines: ${n(s.social?.routines)} · custom foods: ${n(s.social?.customFoods)}`,
    '',
    `<b>🌐 Language:</b> ${list(s.languages)}`,
    `<b>🎯 Goal:</b> ${list(s.goals)}`,
  ];
  return lines.join('\n');
}

export async function sendStats(chatId) {
  return send(chatId, formatStats(await collectStats()));
}
