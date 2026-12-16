import type { ProviderTask } from "./intent.ts";
import {
  LocalTextModerator,
  RULE_VERSION,
  type TextModerator,
} from "./moderation.ts";

const brand: unique symbol = Symbol("reviewed-completion");
export interface ApprovedCompletion {
  readonly [brand]: true;
}
const bodies = new WeakMap<
  ApprovedCompletion,
  { body: string; task: ProviderTask }
>();

export class ContentError extends Error {
  readonly decision: "block" | "review";
  readonly ruleVersion: string;
  readonly code: "content_blocked" | "content_review";
  constructor(decision: "block" | "review", ruleVersion = RULE_VERSION) {
    super(
      decision === "block"
        ? "这段内容无法处理，请修改描述后重新提交。"
        : "这段描述暂时无法确认安全，请改成清晰、非露骨的画面描述后重试。"
    );
    this.name = "ContentError";
    this.decision = decision;
    this.ruleVersion = ruleVersion;
    this.code = decision === "block" ? "content_blocked" : "content_review";
  }
}

/** No text, dictionary entries or matched spans leave this boundary. */
export async function reviewTexts(
  texts: readonly string[],
  moderator: TextModerator = new LocalTextModerator()
): Promise<void> {
  const results = await Promise.all(
    [...texts, texts.join("\n")].map(async (text) => {
      try {
        return await moderator.review(text);
      } catch {
        // biome-ignore lint/style/useErrorCause: Classifier exceptions may contain the reviewed text.
        throw new ContentError("review");
      }
    })
  );
  for (const result of results) {
    if (result?.decision !== "allow") {
      throw new ContentError(
        result?.decision === "block" ? "block" : "review",
        result?.ruleVersion
      );
    }
  }
}

export function taskTexts(task: ProviderTask): string[] {
  return [
    task.source,
    ...Object.values(task.locked.slots),
    ...Object.values(task.context ?? {}).flat(),
  ];
}

/** Every issuer executes preflight. The capability cannot be forged over HTTP. */
export async function approveCompletion(
  task: ProviderTask,
  body: string,
  moderator: TextModerator
): Promise<ApprovedCompletion> {
  await reviewTexts(taskTexts(task), moderator);
  // Review the exact final HTTP body, including all messages and the schema.
  await reviewTexts([body], moderator);
  const approval: ApprovedCompletion = Object.freeze({
    [brand]: true as const,
  });
  bodies.set(approval, { body, task });
  return approval;
}

export function approvedBody(approval: ApprovedCompletion): string {
  const body = bodies.get(approval);
  if (body === undefined) {
    throw new ContentError("review");
  }
  return body.body;
}

export function approvedTask(approval: ApprovedCompletion): ProviderTask {
  const data = bodies.get(approval);
  if (!data) {
    throw new ContentError("review");
  }
  return data.task;
}
