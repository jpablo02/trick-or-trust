---
{
  "title": "The relay is not trusted",
  "shelf": "lab-notes",
  "summary": "A message relay can delay or drop messages, so security must not depend on it. Verify everything on your own side and fail closed.",
  "sources": [
    { "file": "docs/threat-model.md", "where": "The Relay is untrusted" }
  ],
  "reviewed": true
}
---
# The relay is not trusted

The Relay in this project carries challenges, challenge responses and binding credentials between the agent's machine and the owner's phone. Security never depends on it.

## How that works

The Guard verifies each response with the Seal, against the challenge it created, the owner key and the nonce store. All three are held in the Guard's own process. Nothing from the Relay is used as an input for them. A forged, replayed, expired or wrong-key response is denied. A response for another challenge is denied as a mismatch.

A malformed body or an unexpected status is denied. If the Relay is unreachable, the action is denied. A malicious or broken Relay can cause a denial of service, never an approval.

## What the Relay stores

No secrets. Challenges are not secret, responses are signed values, and binding credentials are public SD-JWT VCs without private disclosures.

## Accepted risks, stated plainly

- A third party who learns a challenge id can read or answer that one challenge. Answering needs the owner key, so they cannot approve anything.
- A thief who reads a delivery before the rightful reader takes the single delivery causes a denied action or a failed binding. The owner retries. It is not an approval.
- The Relay limits request rates and stored items. Exhausting them is a denial of service, which fails closed.

## Takeaway

Treat a transport as hostile, check every value on your side, and decide what a failure does before you write the happy path.
