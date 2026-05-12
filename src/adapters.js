import { createLineItem } from "./domain.js";

const numberWords = new Map([
  ["one", 1],
  ["two", 2],
  ["three", 3],
  ["four", 4],
  ["five", 5],
  ["six", 6],
  ["seven", 7],
  ["eight", 8],
  ["nine", 9],
  ["ten", 10],
  ["eighty-five", 85],
  ["eighty five", 85]
]);

export class MockTranscriptionAdapter {
  async transcribe({ transcript }) {
    await wait(250);
    return transcript.trim();
  }
}

export class HeuristicAIExtractionAdapter {
  async extract({ job, transcript }) {
    await wait(350);

    const laborHours = extractLaborHours(transcript);
    const partsCost = extractPartsCost(transcript);
    const workSummary = summarizeWork(transcript);
    const followUp = extractFollowUp(transcript);
    const lineItems = [
      createLineItem({
        description: `Labor - ${job.tradeType.toLowerCase()} service`,
        quantity: laborHours,
        unitPrice: job.laborRate
      })
    ];

    if (partsCost > 0) {
      lineItems.push(
        createLineItem({
          description: "Parts and materials",
          quantity: 1,
          unitPrice: partsCost
        })
      );
    }

    const total = lineItems.reduce((sum, item) => sum + item.total, 0);

    return {
      summary: workSummary,
      lineItems,
      recommendedFollowUp: followUp,
      customerMessage: buildCustomerMessage({
        customerName: job.customer.name,
        summary: workSummary,
        followUp,
        total
      })
    };
  }
}

export class HtmlDocumentAdapter {
  formatCurrency(value) {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0
    }).format(value);
  }
}

function extractLaborHours(transcript) {
  const lower = transcript.toLowerCase();
  const numericMatch = lower.match(/(\d+(?:\.\d+)?)\s*(?:hour|hr)/);
  if (numericMatch) return Number(numericMatch[1]);

  for (const [word, value] of numberWordsBySpecificity()) {
    if (lower.includes(`${word} hour`) || lower.includes(`${word} hours`)) {
      return value;
    }
  }

  return 1;
}

function extractPartsCost(transcript) {
  const lower = transcript.toLowerCase();
  const moneyMatch = lower.match(/parts (?:were|cost|came to)?\s*\$?(\d+)/);
  if (moneyMatch) return Number(moneyMatch[1]);

  for (const [word, value] of numberWordsBySpecificity()) {
    const escapedWord = word.replace(" ", "\\s+");
    const partsPattern = new RegExp(`parts\\s+(?:were|cost)\\s+${escapedWord}(?:\\s|\\.|$)`);
    if (partsPattern.test(lower)) {
      return value;
    }
  }

  return 0;
}

function summarizeWork(transcript) {
  const firstSentence = transcript.split(/[.!?]/).map((part) => part.trim()).find(Boolean);
  if (!firstSentence) return "Completed the requested field service work.";
  return sentenceCase(firstSentence);
}

function extractFollowUp(transcript) {
  const match = transcript.match(/recommend(?:ed)?\s+([^.!?]+)/i);
  if (!match) return "No follow-up needed.";
  return sentenceCase(match[1].trim());
}

function buildCustomerMessage({ customerName, summary, followUp, total }) {
  const firstName = customerName.split(" ")[0] || "there";
  const totalText = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0
  }).format(total);
  const followUpText = followUp === "No follow-up needed." ? "" : ` I also recommend: ${followUp.toLowerCase()}.`;
  return `Hi ${firstName}, the job is complete. ${summary}. Total comes to ${totalText}.${followUpText}`;
}

function sentenceCase(value) {
  const trimmed = value.trim().replace(/\.$/, "");
  return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}`;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function numberWordsBySpecificity() {
  return Array.from(numberWords.entries()).sort((a, b) => b[0].length - a[0].length);
}
