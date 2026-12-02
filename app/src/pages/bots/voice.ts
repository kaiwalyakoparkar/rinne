// H3: read replies aloud with the system's speech voices (speechSynthesis). Off by default; a per-viewer choice.
import { useEffect, useState } from "react";
import { pref } from "./types";

export type Voice = { on: boolean; voice: string; rate: number };
const OFF: Voice = { on: false, voice: "", rate: 1 };

export const voicePref = (v?: Voice): Voice => {
  try { return { ...OFF, ...JSON.parse(pref("bot-voice", v ? JSON.stringify(v) : undefined) || "{}") }; } catch { return OFF; }
};
export const canSpeak = () => typeof window !== "undefined" && "speechSynthesis" in window;

/** Markdown read as words: no code blocks, links read by their text, no symbols. */
export const spoken = (md: string) => md.replace(/```[\s\S]*?```/g, " (code) ").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/https?:\/\/\S+/g, "a link").replace(/[*_`#>|]/g, "").replace(/\s+/g, " ").trim();

const subs = new Set<(on: boolean) => void>();
export function speak(text: string) {
  if (!canSpeak()) return;
  const v = voicePref();
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(spoken(text));
  u.rate = v.rate;
  const pick = speechSynthesis.getVoices().find((x) => x.voiceURI === v.voice);
  if (pick) u.voice = pick;
  u.onend = u.onerror = () => subs.forEach((f) => f(false));
  subs.forEach((f) => f(true));
  speechSynthesis.speak(u);
}
export function hush() { if (canSpeak()) speechSynthesis.cancel(); subs.forEach((f) => f(false)); }

export function useSpeaking() {
  const [on, setOn] = useState(false);
  useEffect(() => { subs.add(setOn); return () => { subs.delete(setOn); }; }, []);
  return on;
}

export function useVoices() {
  const [list, setList] = useState<SpeechSynthesisVoice[]>(() => (canSpeak() ? speechSynthesis.getVoices() : []));
  useEffect(() => {
    if (!canSpeak()) return;
    const f = () => setList(speechSynthesis.getVoices());
    speechSynthesis.addEventListener("voiceschanged", f);
    return () => speechSynthesis.removeEventListener("voiceschanged", f);
  }, []);
  return list;
}
