// Plain words for the Harness screens. Everything here is behind t() so it translates, and scripts/harness-words.mjs
// checks it for the engine's words (no "worker", "tuner", "holdout", ...).
import { t } from "../../i18n";
import type { AnswerKind, CheckKind, Preset, StoryKind } from "./hx";

/** Starting points, by the backend's template id. The backend's own title/blurb is used for an id not listed here. */
export const TEMPLATE_WORDS: Record<string, { title: string; blurb: string }> = {
  issues: { title: t("Tag issues"), blurb: t("Pick the right tags for a new GitHub issue, like bug, docs, feature.") },
  support: { title: t("Sort support messages"), blurb: t("Put each customer message into one category.") },
  fields: { title: t("Pull fields out of text"), blurb: t("Read an invoice or an email and fill in fields like amount and date.") },
  summary: { title: t("Summarise"), blurb: t("Write a short summary in a set number of sentences.") },
  yesno: { title: t("Yes/no decision"), blurb: t("Answer yes or no to the same question each time.") },
  reply: { title: t("Write a reply"), blurb: t("Draft a reply in your voice.") },
  session: { title: t("Start from a finished session"), blurb: t("Use what you asked Claude in a session you already ran.") },
  blank: { title: t("Blank"), blurb: t("Start from nothing and write it yourself.") },
};

/** One made-up example row per starting point, shown on question 2 before there are any rows. */
export const EXAMPLE_HINTS: Record<string, { input: string; answer: string }> = {
  issues: { input: t("Search returns nothing for words with accents. Steps: type café, press Enter."), answer: "bug" },
  support: { input: t("I was charged twice this month."), answer: "billing" },
  fields: { input: t("Invoice 2231 from Northwind Ltd, total €1,240, dated 3 Nov 2026"), answer: "amount: 1240 · date: 2026-11-03 · vendor: Northwind Ltd" },
  summary: { input: t("A long email about moving the team meeting, the new room and who brings what."), answer: t("The meeting moves to Friday at 10 in room 4.") },
  yesno: { input: t("Hi, can I get my money back for last month?"), answer: t("yes") },
  reply: { input: t("Where is my order? It has been two weeks."), answer: t("Sorry for the wait. Your order left our warehouse today; here is the tracking link.") },
  session: { input: t("The text Claude gets each time"), answer: t("The answer you want back") },
  blank: { input: t("The text Claude gets each time"), answer: t("The answer you want back") },
};

export const ANSWER_WORDS: Record<AnswerKind, string> = {
  labels: t("A few tags from a list"),
  choice: t("One choice from a list"),
  fields: t("Some fields filled in"),
  text: t("Free text"),
  yesno: t("Yes or no"),
};

export const CHECK_WORDS: Record<CheckKind, { title: string; example: string }> = {
  exact: { title: t("Exact match"), example: t("Right answer “Paris”: “Paris” is right, “Paris, France” is wrong.") },
  labels: { title: t("Same set of tags"), example: t("Right answer “bug, docs”: “bug, docs” is right, “bug” is half right, “bug, feature” gets nothing (one right minus one wrong).") },
  contains: { title: t("Contains these words"), example: t("Must say “refund”: “We sent your refund” is right, “We are sorry” is wrong.") },
  number: { title: t("Number within ±"), example: t("Right answer 120, within ± 5: 118 is right, 130 is wrong.") },
  fields: { title: t("Every field matches"), example: t("Each field counts on its own: amount and date right, vendor wrong = 67 %.") },
  claude: { title: t("Claude judges with your description"), example: t("You describe a good answer, like “Mentions the root cause and is under 3 sentences.”") },
  python: { title: t("Your own Python check (advanced)"), example: t("Plain Python that gets the answer and the right answer and gives a score from 0 to 1.") },
};
export const JUDGE_WARNING = t("Claude grades the answers. Easy for free text, but Rinne might learn to please the grader instead of you. Check a few answers yourself before you trust it.");

export const PRESET_WORDS: Record<Preset, { title: string; blurb: string }> = {
  quick: { title: t("Quick try"), blurb: t("Practises once. Good to see that everything works.") },
  normal: { title: t("Normal"), blurb: t("Practises 3 times. Most jobs need this.") },
  thorough: { title: t("Thorough"), blurb: t("Practises 5 times. Slower, and finds more.") },
};

/** The story lines' words, by the backend's text_key ("harness.story.<k>"); vars fill the {names}. Where a check gives
 * partial credit (not right/wrong), the percent words are used. A key not listed shows as it came. */
const STORY: Record<string, string> = {
  trying: t("Trying the current instructions on your {examples} examples, {repeats} times each…"),
  progress: t("{done} of {total} tries done…"),
  result: t("{right} of {of} right on average."),
  thinking: t("The coach is looking at the misses for an idea…"),
  idea: t("The coach suggests: {reason} It expects: {predicted}"),
  ask: t("Do you want to try this idea?"),
  testing: t("Testing the idea on your examples…"),
  kept: t("{right} of {of} right (it was {before_right} of {of}). Better, and not by luck. Kept."),
  not_better: t("{right} of {of} right. Not clearly better. Undone."),
  skipped: t("You skipped this idea. Nothing changed."),
  no_idea: t("The coach had no new idea this time."),
  "blocked.lesson": t("It tried to remove a lesson from your corrections, so the change was undone."),
  "blocked.permissions": t("It tried to give Claude more permissions than you allowed, so the change was undone."),
  "blocked.secret": t("It tried to look at the right answers or at how answers are judged, so the change was undone."),
  "blocked.outside": t("It tried to change more than the instructions, so the change was undone."),
  blocked: t("It broke one of the coach's safety rules, so the change was undone."),
  final_check: t("Checking on the {aside} set-aside examples…"),
  done: t("Finished practising: {right} of {of} right (it was {before_right} of {of} at the start)."),
  final_skipped: t("Nothing changed, so there was nothing new to check on the set-aside examples."),
  undo: t("You undid the change from practice {round}. Checking again…"),
  stopped: t("Stopped. The instructions stay as the last kept change left them."),
  check_changed: t("You changed how answers are judged: {check}."),
  error: t("Something went wrong: {error}"),
};
const STORY_PCT: Record<string, string> = {
  result: t("{pct} % on average."),
  kept: t("{pct} % (it was {before_pct} %). Better, and not by luck. Kept."),
  not_better: t("{pct} %. Not clearly better. Undone."),
  done: t("Finished practising: {pct} % (it was {before_pct} % at the start)."),
};
const IDEA_SHORT = t("The coach suggests: {reason}");

export type FinalCheck = { right: number; of: number; before_right: number; pct?: number | null; before_pct?: number | null };
/** The check on the set-aside examples, worded by the same rule as every result (Check::binary): "3 of 4 right" for
 * right/wrong checks, else a percentage (a final check from before percentages were kept: right of n). The job page's
 * result and the story both say it with this. */
export function finalText(f: FinalCheck, binary: boolean): string {
  if (binary) return t("Checked on the {of} set-aside examples: {right} of {of} right (it was {before} of {of} before).", { of: f.of, right: f.right, before: f.before_right });
  const pct = (p: number | null | undefined, right: number) => Math.round(p ?? (100 * right) / Math.max(1, f.of));
  return t("Checked on the set-aside examples: {pct} % (it was {before} % before).", { pct: pct(f.pct, f.right), before: pct(f.before_pct, f.before_right) });
}

/** A story line in words. Percents are rounded; a missing {name} stays empty. */
export function storyText(key: string, vars: Record<string, string | number>, binary: boolean): string {
  let k = key.replace(/^harness\.story\./, "");
  if (k === "final") return finalText(vars as unknown as FinalCheck, binary);
  if (k === "blocked" && STORY[`blocked.${vars.why_key}`]) k = `blocked.${vars.why_key}`; // which safety rule, by why_key
  const text = (k === "idea" && !String(vars.predicted ?? "").trim()) ? IDEA_SHORT : (!binary && STORY_PCT[k]) || STORY[k];
  if (!text) return key;
  if (k === "check_changed") vars = { ...vars, check: CHECK_WORDS[vars.check_kind as CheckKind]?.title ?? String(vars.check_kind ?? "") };
  return text.replace(/\{(\w+)\}/g, (_, n) => { const v = vars[n]; return v == null ? "" : /pct$/.test(n) ? String(Math.round(Number(v))) : String(v); });
}
export const STORY_TONE: Record<StoryKind, "ok" | "warn" | "bad" | "plain"> = {
  trying: "plain", result: "plain", idea: "warn", ask: "warn", kept: "ok", undone: "plain", blocked: "bad", final: "ok", stopped: "plain", error: "bad",
};
