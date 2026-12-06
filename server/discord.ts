import { decryptSecret } from './crypto.ts';
import { db } from './db.ts';
import { broadcastToOrg } from './ws.ts';

export async function getDiscordWebhookUrl(organizationId: string): Promise<string> {
  const settings = await db.getSettings(organizationId);
  const fromDb = decryptSecret(settings.discord_webhook_enc);
  if (fromDb) return fromDb;
  return process.env.DISCORD_WEBHOOK_URL?.trim() || '';
}

export async function sendDiscordNotification(
  organizationId: string,
  input: {
    type:
      | 'interested_reply'
      | 'meeting_request'
      | 'positive_reply'
      | 'inbound_reply'
      | 'campaign_completed'
      | 'mailbox_error'
      | 'sending_error'
      | 'quality_attention'
      | 'system_error'
      | 'test';
    title: string;
    message: string;
    fields?: Array<{ name: string; value: string; inline?: boolean }>;
  }
): Promise<{ sent: boolean; error?: string }> {
  const webhookUrl = await getDiscordWebhookUrl(organizationId);
  const colorMap: Record<string, number> = {
    interested_reply: 0x10b981,
    meeting_request: 0x3b82f6,
    positive_reply: 0x22c55e,
    inbound_reply: 0x38bdf8,
    campaign_completed: 0x6366f1,
    mailbox_error: 0xef4444,
    sending_error: 0xf59e0b,
    quality_attention: 0xf59e0b,
    system_error: 0xef4444,
    test: 0x3b82f6,
  };

  let sent = false;
  let errMsg = '';

  if (webhookUrl) {
    try {
      const parsed = new URL(webhookUrl);
      if (parsed.protocol !== 'https:' || !parsed.hostname.endsWith('discord.com')) {
        throw new Error('Webhook URL must be a valid https://discord.com webhook.');
      }
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'GLIDE AI',
          embeds: [
            {
              title: input.title,
              description: input.message.slice(0, 1800),
              color: colorMap[input.type] ?? 0x3b82f6,
              fields: input.fields?.slice(0, 8) || [],
              timestamp: new Date().toISOString(),
              footer: { text: 'GLIDE AI Autonomous Outreach' },
            },
          ],
        }),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Discord returned ${res.status}: ${text.slice(0, 200)}`);
      }
      sent = true;
    } catch (err) {
      errMsg = err instanceof Error ? err.message : String(err);
    }
  } else {
    errMsg = 'Discord webhook URL is not configured.';
  }

  const notif = await db.createNotification({
    organization_id: organizationId,
    type: input.type,
    title: input.title,
    message: input.message,
    is_read: false,
    sent_to_discord: sent,
  });

  broadcastToOrg(organizationId, 'notification:created', notif);

  return { sent, error: errMsg || undefined };
}
