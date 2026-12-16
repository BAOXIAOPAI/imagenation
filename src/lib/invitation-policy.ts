export const INVITATION_REWARD = 100;
export const INVITATION_SPEND_THRESHOLD = 10;

const DAY_MS = 86_400_000;
const BEIJING_OFFSET_MS = 28_800_000;

export function invitationDay(now = Date.now()) {
  return Math.floor((now + BEIJING_OFFSET_MS) / DAY_MS);
}

export function invitationDayStart(day: number) {
  return day * DAY_MS - BEIJING_OFFSET_MS;
}
