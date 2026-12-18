#!/usr/bin/env node
import { chromium } from 'playwright';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseHumanforceCsv } from '../src/lib/humanforceCsv.mjs';
import { loginHumanforce, sessionOptions, saveEncryptedSession, HumanVerificationRequired } from './humanforce-session.mjs';

export const PROTOCOL = 'humanforce-replace-v2';
export function perthDate(offset = 0, now = new Date()) {
  const local = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Perth', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const date = new Date(`${local}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
export function configuration(env) {
  for (const name of ['HUMANFORCE_USERNAME','HUMANFORCE_PASSWORD','SHIFTFLOW_URL','AUTOMATION_TOKEN']) {
    if (!env[name]?.trim()) throw new Error(`Missing configuration: ${name}`);
  }
  const integer = (name, fallback, max) => {
    const raw = env[name] ?? fallback;
    if (!/^\d+$/.test(raw) || +raw > max) throw new Error(`Invalid configuration: ${name}`);
    return +raw;
  };
  const app = new URL(env.SHIFTFLOW_URL);
  const humanforce = new URL(env.HUMANFORCE_URL || 'https://fjspearwood.humanforce.com/Account/LogOn?ReturnUrl=%2fReporting%2fRosterDailyCoverageReportByRole');
  if (app.protocol !== 'https:' || app.username || app.password || app.pathname !== '/' || app.search || app.hash) throw new Error('SHIFTFLOW_URL must be an HTTPS origin.');
  if (humanforce.protocol !== 'https:' || humanforce.username || humanforce.password || !humanforce.hostname.endsWith('.humanforce.com')) throw new Error('Invalid Humanforce HTTPS URL.');
  if (env.DRY_RUN !== undefined && !['true','false'].includes(env.DRY_RUN)) throw new Error('DRY_RUN must be true or false.');
  const max = integer('MAX_DAYS_AHEAD', '21', 60);
  if (max < 1) throw new Error('MAX_DAYS_AHEAD must be at least 1.');
  return { app: app.origin, humanforce: humanforce.href, offset: integer('TARGET_DATE_OFFSET_DAYS','0',60), max,
    dryRun: env.DRY_RUN !== 'false', site: env.HUMANFORCE_SITE || 'Phoenix / Spearwood' };
}

const log = (event, fields = {}) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));
export async function requestSync(config, env, path, body, fetcher = fetch) {
  const res = await fetcher(`${config.app}/api/automation/${path}`, {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(90000),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.AUTOMATION_TOKEN}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await res.json().catch(() => null);
  if (!res.ok || result?.protocol !== PROTOCOL || (!body && result.ready !== true)) throw new Error(`ShiftFlow readiness/import failed (HTTP ${res.status}).`);
  return result;
}

export async function setDate(page, date) {
  const input = page.locator('#reportDate');
  await input.waitFor({ state: 'visible' });
  const type = await input.getAttribute('type');
  const [year, month, day] = date.split('-');
  const text = type === 'date' ? date : `${day}/${month}/${year}`;
  if ((await input.inputValue()).trim() === text) return;
  if (await input.getAttribute('readonly') !== null) {
    await input.click();
    const calendar = page.locator('#ui-datepicker-div');
    const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
    let selected = false;
    for (let step = 0; step < 36; step++) {
      const choice = calendar.locator(`td[data-year="${year}"][data-month="${Number(month) - 1}"] a[data-date="${Number(day)}"]`);
      if (await choice.count() === 1) { await choice.click(); selected = true; break; }
      const heading = (await calendar.locator('.ui-datepicker-title').innerText()).trim();
      const match = heading.match(/^([A-Za-z]+)\s+(\d{4})$/);
      const shownMonth = match ? months.indexOf(match[1]) : -1;
      if (!match || shownMonth < 0) throw new Error('Unrecognised Humanforce calendar heading.');
      const distance = (+year * 12 + +month - 1) - (+match[2] * 12 + shownMonth);
      if (!distance) throw new Error('Requested Humanforce calendar day is unavailable.');
      await calendar.locator(distance > 0 ? '.ui-datepicker-next' : '.ui-datepicker-prev').click();
    }
    if (!selected) throw new Error('Requested Humanforce date exceeds calendar navigation limit.');
  } else {
    await input.fill(text);
    await input.press('Tab');
  }
  if ((await input.inputValue()).trim() !== text) throw new Error('Humanforce did not retain the requested report date.');
}

async function exportReport(popup, format) {
  const name = format === 'csv' ? /CSV|comma.?separated/i : /Acrobat.*PDF/i;
  let link = popup.getByRole('link', { name });
  if (!(await link.isVisible().catch(() => false))) {
    await popup.locator('#trv-main-menu-export-command').getByTitle('Export').click();
  }
  await link.waitFor({ state: 'visible', timeout: 15000 });
  if (await link.count() !== 1) throw new Error(`No unique ${format} export option.`);
  const [download] = await Promise.all([popup.waitForEvent('download', { timeout: 30000 }), link.click()]);
  if (await download.failure()) throw new Error(`${format} download failed.`);
  const file = await download.path();
  if (!file) throw new Error('Download file unavailable.');
  const bytes = await readFile(file);
  if (!bytes.length || bytes.length > (format === 'csv' ? 2_000_000 : 14_000_000)) throw new Error('Invalid export size.');
  if (format === 'pdf' && bytes.subarray(0,5).toString() !== '%PDF-') throw new Error('Export is not a PDF.');
  return bytes;
}

// Freeze the calendar at launch, even if a catch-up spans Perth midnight.
export function scanDates(config, now, gaps) {
  const dates = Array.from({ length: config.max }, (_, i) => perthDate(config.offset + i, now));
  if (!gaps) return dates;
  if (gaps.today !== perthDate(0, now) || !Array.isArray(gaps.missing)) {
    throw new Error('Could not confirm the recovery date window.');
  }
  return dates.slice(0, 3).filter(date => gaps.missing.includes(date));
}

// Only retry the read, never the database request. An empty report tomorrow
// may just be unpublished, but today needs a second look before we move on.
export async function readDay(date, today, read, pause = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const report = await read(attempt === 1);
      if (report || date !== today || attempt) return report;
    } catch (e) {
      if (attempt || e instanceof HumanVerificationRequired) throw e;
    }
    log('retry_report', { date });
    await pause(3000);
  }
}

async function downloadDay(page, date, allowPdf) {
  await setDate(page, date);
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.getByText('Print Preview', { exact: true }).click()]);
  try {
    await popup.waitForLoadState();
    const state = await Promise.any([
      popup.getByText(/did not produce any significant content/i).waitFor({ state: 'visible', timeout: 30000 }).then(() => 'empty'),
      popup.getByText(/Daily Staff Coverage By Role/).first().waitFor({ state: 'visible', timeout: 30000 }).then(() => 'populated'),
    ]);
    if (state === 'empty') return null;
    try { return { format: 'csv', bytes: await exportReport(popup, 'csv') }; }
    catch (error) {
      if (!allowPdf) throw error;
      log('csv_export_unavailable', { date });
      return { format: 'pdf', bytes: await exportReport(popup, 'pdf') };
    }
  } finally { await popup.close().catch(() => {}); }
}

export async function scanReports(dates, today, read, apply, reportIssue) {
  let checked = 0, review = false, failed = 0;
  for (const date of dates) {
    log('checking', { date });
    let report;
    try { report = await read(date); }
    catch (error) {
      if (error instanceof HumanVerificationRequired) throw error;
      await reportIssue(date, 'export');
      failed++;
      continue;
    }
    if (!report) {
      log('unpublished', { date });
      if (date === today) {
        await reportIssue(date, 'unpublished');
        review = true;
      }
      continue;
    }
    // Invalid CSV never falls back to PDF or prevents checking later dates.
    if (report.format === 'csv') {
      try { parseHumanforceCsv(report.bytes.toString('utf8'), date, report.site); }
      catch {
        await reportIssue(date, 'validation');
        failed++;
        continue;
      }
    }
    // An uncertain POST stops the run. It must never be blindly replayed.
    const result = await apply(date, report);
    if (result.date !== date || typeof result.can_apply !== 'boolean' || !Array.isArray(result.flags)) {
      throw new Error('Invalid reconciliation receipt.');
    }
    if (!result.can_apply || result.flags.length || report.format !== 'csv') review = true;
    checked++;
  }
  return { checked, failed, review };
}

export function recoveryOnly(previous, now) {
  // A missed morning launch must not replace edits or sick calls made during trading.
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Australia/Perth', hour: '2-digit', hourCycle: 'h23' }).format(now));
  const minutes = hour * 60 + now.getUTCMinutes();
  return previous === perthDate(0, now) || minutes < 300 || minutes >= 345;
}

async function scheduledScan(config, env, now) {
  if (config.dryRun || !env.SHIFTFLOW_SCHEDULE_DIRECTORY) return {};
  const marker = path.join(env.SHIFTFLOW_SCHEDULE_DIRECTORY, 'full-scan-date.txt');
  let previous;
  try { previous = await readFile(marker, 'utf8'); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (!recoveryOnly(previous, now)) return { marker };
  return { gaps: await requestSync(config, env, 'gaps') };
}

export async function main(env = process.env) {
  const config = configuration(env);
  // Never send exports to an old deployment with the unsafe PDF importer.
  const readiness = await requestSync(config, env, 'roster-csv');
  if ((env.SHIFTFLOW_SCHEDULE_DIRECTORY || env.REQUIRE_RECOVERY === 'true') && readiness.supportsEmptyOnly !== true) {
    throw new Error('Deploy the ShiftFlow recovery endpoints before updating the Windows task.');
  }
  if (env.PREFLIGHT_ONLY === 'true') { log('preflight_ok'); return; }
  const now = new Date(), today = perthDate(0, now);
  const { marker, gaps } = await scheduledScan(config, env, now);
  const dates = scanDates(config, now, gaps);
  if (!dates.length) { log('no_gaps', { today }); return; }
  async function issue(date, reason) {
    log('report_issue', { date, reason });
    if (!config.dryRun) await requestSync(config, env, 'gaps', { date, reason });
  }
  const setupSession = env.SESSION_SETUP === 'true';
  if (setupSession && !env.HUMANFORCE_SESSION_FILE) throw new Error('Encrypted session destination is required.');
  // Keep a verified session in the same normal browser mode used at setup.
  // No verification controls, user agents or browser fingerprints are altered.
  const savedSession = Boolean(env.HUMANFORCE_STORAGE_STATE);
  const browser = await chromium.launch({ headless: !setupSession && !savedSession,
    ...(savedSession && !setupSession && !config.dryRun ? { args: ['--start-minimized'] } : {}) });
  let stage = 'login';
  try {
    const context = await browser.newContext({ acceptDownloads: true, timezoneId: 'Australia/Perth', ...sessionOptions(env) });
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    if (setupSession) log('verification_window_open', { message: 'Complete Humanforce verification in the browser. Session setup does not import rosters.' });
    await loginHumanforce(page, config, env, setupSession);
    log('signed_in');
    stage = 'session_refresh';
    if (env.HUMANFORCE_SESSION_FILE) saveEncryptedSession(await context.storageState(), env.HUMANFORCE_SESSION_FILE);
    if (setupSession) { log('encrypted_session_saved'); return; }
    stage = 'report_settings';
    if (!(await page.locator('#reportDate').isVisible())) await page.getByText('Settings', { exact: true }).click();
    // Write under the launcher's exclusive lock after login, before any
    // mutation. Later triggers only check for gaps.
    if (marker) await writeFile(marker, today);
    stage = 'reports';
    const summary = await scanReports(dates, today, async date => {
      const report = await readDay(date, today, retry => downloadDay(page, date, retry));
      return report && { ...report, site: config.site };
    }, async (date, { format, bytes }) => {
      stage = 'reconciliation';
      const result = await requestSync(config, env, 'roster-' + format, {
        date, dryRun: config.dryRun, emptyOnly: Boolean(gaps),
        ...(format === 'csv' ? { csv: bytes.toString('utf8') } : { pdf: bytes.toString('base64') }),
      });
      if (result.dry_run !== config.dryRun || (!config.dryRun && result.can_apply && !result.run_id)) {
        throw new Error('Could not confirm the import receipt.');
      }
      if (config.dryRun && env.SHIFTFLOW_PREVIEW_DIRECTORY) {
        await writeFile(path.join(env.SHIFTFLOW_PREVIEW_DIRECTORY, date + '.json'), JSON.stringify(result, null, 2));
      }
      log('day_complete', { date, format, dry_run: config.dryRun, shifts_created: result.shifts_created,
        shifts_deleted: result.shifts_deleted, proposed_deletions: result.proposed_deletions,
        proposed_shifts: result.proposed_shifts, duplicates: result.duplicates, flags: result.flags?.length ?? 0 });
      stage = 'reports';
      return result;
    }, issue);
    log('complete', { days_checked: summary.checked, failed: summary.failed, needs_review: summary.review, dry_run: config.dryRun });
    if (summary.failed || (!summary.checked && !gaps)) throw new Error('Some reports failed or no published dates were validated.');
    if (summary.review) process.exitCode = 2;
  } catch (error) {
    if (stage === 'login' && !setupSession) {
      await issue(dates[0], error instanceof HumanVerificationRequired ? 'verification' : 'login').catch(() => log('issue_logging_failed'));
    }
    if (error instanceof HumanVerificationRequired) throw error;
    // Browser errors can include DOM text or names. Keep only the stage.
    throw new Error('Humanforce sync stopped at ' + stage + '. Check the daily log and roster status.');
  } finally { await browser.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { log('failed', { message: error.message }); process.exitCode = 1; });
}
