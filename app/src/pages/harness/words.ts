// Plain words for the Harness screens. Everything here is behind t() so it translates, and scripts/harness-words.mjs
// checks it for the engine's words (no "worker", "tuner", "holdout", ...).
import { t } from "../../i18n";
import type { AnswerKind, CheckKind, Preset, StoryKind } from "./hx";

/** Starting points, by the backend's template id. The backend's own title/blurb is used for an id not listed here. */
export const TEMPLATE_WORDS: Record<string, { title: string; blurb: string }> = {
  issues: { title: t("Tag issues"), blurb: t("Pick the right tags for a new GitHub issue, like bug, docs, feature.") },
  support: { title: t("Sort support messages"), blurb: t("Put each customer message into one category.") },
  extract: { title: t("Pull fields out of text"), blurb: t("Read an invoice or an email and fill in fields like amount and date.") },
  summary: { title: t("Summarise"), blurb: t("Write a short summary in a set number of sentences.") },
  yesno: { title: t("Yes/no decision"), blurb: t("Answer yes or no to the same question each time.") },
  reply: { title: t("Write a reply"), blurb: t("Draft a reply in your voice.") },
  session: { title: t("Start from a finished session"), blurb: t("Use what you asked Claude in a session you already ran.") },
  blank: { title: t("Blank"), blurb: t("Start from nothing and write it yourself.") },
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

/** The story lines' words. The backend sends text_key (one of these, in English) and vars; the screen shows
 * t(text_key, vars), so a key not listed still shows, in English. */
export const STORY_KEYS = [
  t("Started practising."),
  t("Trying the current instructions on your {n} examples, {times} times each… {done} of {total} done"),
  t("{right} of {of} right on average."),
  t("{pct} % on average."),
  t("The coach looked at the {misses} misses and suggests: {idea} It expects {expect}"),
  t("Do you want to try this idea? Keep trying it, or skip it."),
  t("Testing the idea… {right} of {of} right. Better, and not by luck (at least +{gain} in a fair test). Kept."),
  t("Testing the idea… {pct} %. Better, and not by luck (at least +{gain} points in a fair test). Kept."),
  t("You kept trying the idea."),
  t("You skipped this idea. Undone."),
  t("Not clearly better. Undone."),
  t("The coach broke a safety rule ({why}). Undone."),
  t("Checked on the {of} set-aside examples: {right} of {of} right (it was {before} of {of} before)."),
  t("Checked on the set-aside examples: {pct} % (it was {before} % before)."),
  t("Stopped. The instructions stay as the last kept change left them."),
  t("Something went wrong: {why}"),
];
export const STORY_TONE: Record<StoryKind, "ok" | "warn" | "bad" | "plain"> = {
  trying: "plain", result: "plain", idea: "warn", ask: "warn", kept: "ok", undone: "plain", blocked: "bad", final: "ok", stopped: "plain", error: "bad",
};
