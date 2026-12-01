/**
 * SLOT FOR SCHEDULES (builder D): replace the body with the bot's schedules and "New routine", which opens D's
 * `ScheduleDialog` for this bot. Mounted in the bot settings panel, section "Routines".
 */
export function BotRoutines({ slug }: { slug: string }) {
  return <p className="small" data-slot="bot-routines" data-bot={slug}>Routines send this bot a message on a schedule. They appear here once Schedules is part of Rinne.</p>;
}
