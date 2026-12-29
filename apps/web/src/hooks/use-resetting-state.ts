import { useState } from "react";

/**
 * A state that starts over when `resetKey` changes, such as a field's draft
 * once the value it edits does. Reset while rendering, so the old state isn't
 * shown first.
 */
export function useResettingState<T extends string>({
	resetKey,
	initial,
}: {
	resetKey: string;
	initial: () => T;
}) {
	const [state, setState] = useState<T>(initial);
	const [shownKey, setShownKey] = useState(resetKey);
	if (shownKey !== resetKey) {
		setShownKey(resetKey);
		setState(initial());
	}
	return [state, setState] as const;
}
