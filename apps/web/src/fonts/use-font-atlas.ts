import { useState, useMemo, useCallback, useEffect } from "react";
import {
	getCachedFontAtlas,
	loadFontAtlas,
	clearFontAtlasCache,
} from "@/fonts/google-fonts";
import type { FontAtlas } from "@/fonts/types";
import { SYSTEM_FONTS } from "@/fonts/system-fonts";

type Status = "idle" | "loading" | "error";

export function useFontAtlas({ open }: { open: boolean }) {
	const [atlas, setAtlas] = useState<FontAtlas | null>(() =>
		getCachedFontAtlas(),
	);
	const [hasFailed, setHasFailed] = useState(false);
	const status: Status = atlas ? "idle" : hasFailed ? "error" : "loading";

	const handleLoaded = useCallback((data: FontAtlas | null) => {
		setAtlas(data);
		setHasFailed(!data);
	}, []);

	useEffect(() => {
		if (open && !atlas) void loadFontAtlas().then(handleLoaded);
	}, [open, atlas, handleLoaded]);

	const retry = useCallback(() => {
		clearFontAtlasCache();
		setHasFailed(false);
		void loadFontAtlas().then(handleLoaded);
	}, [handleLoaded]);

	const fontNames = useMemo(() => {
		if (!atlas) return [];
		return [...Object.keys(atlas.fonts), ...SYSTEM_FONTS].sort();
	}, [atlas]);

	return { atlas, status, fontNames, retry };
}
