export function clone(value) {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }

  return JSON.parse(JSON.stringify(value));
}

export async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}
