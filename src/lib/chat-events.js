// Connects an action the agent runs to the visitor's open chat.
//
// The two sides reach this service separately: the browser through /demo/agent, and Salesforce
// through /agent-actions. Each chat gets a random reference that is passed to the agent as a
// session variable; the agent's actions send it back, and the result is published here so the
// chat can show real cards instead of only the agent's text.
// In memory, like the chats themselves: both requests must reach the same process.

export function createChatEvents() {
  const listeners = new Map(); // ref -> fn(event)
  return {
    /** Listen for one chat's action results. Returns a function that stops listening. */
    subscribe(ref, fn) {
      listeners.set(ref, fn);
      return () => {
        if (listeners.get(ref) === fn) listeners.delete(ref);
      };
    },
    /** @returns {boolean} whether a chat was listening */
    publish(ref, event) {
      const fn = ref && listeners.get(ref);
      if (!fn) return false;
      fn(event);
      return true;
    },
  };
}
