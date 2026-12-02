import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useAppDialogsStore } from "@/desktop/app-dialogs-store";
import { useEditor } from "@/editor/use-editor";
import { getSubtitleTracks } from "@/subtitles/track";
import type { TextTrack } from "@/timeline";
import { ensureVoiceFolder } from "../recording";
import {
	listCuesToSend,
	listCuesToSpeak,
	speakCues,
	speechApi,
	type CueToSpeak,
	type SpeakResult,
	type SpeechChoice,
	type SpeechModel,
	type SpeechProvider,
	type SpeechVoice,
} from "../speech";

// The state behind Speak the subtitles (docs/VOICEOVER.md), apart from its
// fields.

export interface ProviderData {
	provider: SpeechProvider;
	voices: SpeechVoice[];
	models: SpeechModel[];
	quota: { used: number; limit: number } | null;
}

/** The subtitle tracks, and the one picked: the first until another is. */
export function useSubtitleTrack() {
	const tracks = useEditor((e) =>
		getSubtitleTracks({ tracks: e.scenes.getActiveScene().tracks }),
	);
	const [trackId, setTrackId] = useState<string | null>(null);
	const track = tracks.find(({ id }) => id === trackId) ?? tracks[0] ?? null;
	return { tracks, track, setTrackId };
}

/** The provider picked, whether there's a key for it, and its voices, models
 * and quota once it has answered. */
export function useSpeechProvider() {
	const openDialog = useAppDialogsStore((state) => state.openDialog);
	const [provider, setProvider] = useState<SpeechProvider>("system");
	const [keys, setKeys] = useState<Record<
		Exclude<SpeechProvider, "system">,
		boolean
	> | null>(null);
	const [data, setData] = useState<ProviderData | null>(null);
	const [loadError, setLoadError] = useState<{
		provider: SpeechProvider;
		message: string;
	} | null>(null);
	const hasKey = provider === "system" || keys?.[provider] === true;

	// The keys, read again whenever Settings closes.
	useEffect(() => {
		if (openDialog !== null) return;
		let isCurrent = true;
		speechApi
			.keys()
			.then((found) => {
				if (isCurrent) setKeys(found);
			})
			.catch((reason: unknown) => {
				if (isCurrent) {
					setLoadError({ provider, message: String(reason) });
				}
			});
		return () => {
			isCurrent = false;
		};
	}, [openDialog, provider]);

	// The provider's voices, models and quota: asked for once it's picked.
	useEffect(() => {
		if (!hasKey) return;
		let isCurrent = true;
		Promise.all([
			speechApi.voices({ provider }),
			speechApi.models({ provider }),
			speechApi.quota({ provider }),
		])
			.then(([voices, models, quota]) => {
				if (!isCurrent) return;
				setData({ provider, voices, models, quota });
				setLoadError((current) =>
					current?.provider === provider ? null : current,
				);
			})
			.catch((reason: unknown) => {
				if (isCurrent) setLoadError({ provider, message: String(reason) });
			});
		return () => {
			isCurrent = false;
		};
	}, [provider, hasKey]);

	/** The quota asked for again, once characters were sent. */
	const refreshQuota = ({ provider: of }: { provider: SpeechProvider }) => {
		speechApi
			.quota({ provider: of })
			.then((quota) =>
				setData((current) =>
					current?.provider === of ? { ...current, quota } : current,
				),
			)
			.catch(() => undefined);
	};

	return {
		provider,
		setProvider,
		keys,
		hasKey,
		loaded: data?.provider === provider ? data : null,
		error: loadError?.provider === provider ? loadError.message : null,
		refreshQuota,
	};
}

/** The voice, model and instructions picked, as a choice to speak with: none
 * until the provider has answered. */
export function useSpeechChoice({
	provider,
	loaded,
}: {
	provider: SpeechProvider;
	loaded: ProviderData | null;
}) {
	const [pickedVoice, setPickedVoice] = useState<string | null>(null);
	const [pickedModel, setPickedModel] = useState<string | null>(null);
	const [instructions, setInstructions] = useState("");

	const voices = loaded?.voices ?? [];
	const voice =
		pickedVoice !== null && voices.some(({ id }) => id === pickedVoice)
			? pickedVoice
			: provider === "system"
				? ""
				: (voices[0]?.id ?? null);
	const model =
		pickedModel !== null &&
		(loaded?.models ?? []).some(({ id }) => id === pickedModel)
			? pickedModel
			: null;
	const spokenInstructions =
		provider === "openai" && instructions.trim() ? instructions.trim() : null;

	const choice: SpeechChoice | null = useMemo(
		() =>
			loaded && voice !== null
				? { provider, voice, model, instructions: spokenInstructions }
				: null,
		[loaded, provider, voice, model, spokenInstructions],
	);

	return {
		voices,
		voice,
		model,
		instructions,
		choice,
		setPickedVoice,
		setPickedModel,
		setInstructions,
	};
}

/** The track's cues as `choice` speaks them, those not spoken before, and
 * their characters. */
export function useCuesToSpeak({
	track,
	choice,
}: {
	track: TextTrack | null;
	choice: SpeechChoice | null;
}) {
	const assets = useEditor((e) => e.media.getAssets());
	const cues = useMemo(
		() =>
			track && choice
				? listCuesToSpeak({ track, choice, mediaAssets: assets })
				: [],
		[track, choice, assets],
	);
	const toSend = listCuesToSend({ cues });
	const characters = toSend.reduce((sum, { text }) => sum + text.length, 0);
	return { cues, toSend, characters };
}

/** Speaking the cues: how far it's got, how to stop it, and how it went. */
export function useSpeakRun({
	cues,
	choice,
	trackName,
	refreshQuota,
}: {
	cues: CueToSpeak[];
	choice: SpeechChoice | null;
	trackName: string;
	refreshQuota: ({ provider }: { provider: SpeechProvider }) => void;
}) {
	const editor = useEditor();
	const [run, setRun] = useState<{
		index: number;
		count: number;
		controller: AbortController;
	} | null>(null);
	const [result, setResult] = useState<SpeakResult | null>(null);

	const speak = async () => {
		if (!choice || cues.length === 0) return;
		const controller = new AbortController();
		setResult(null);
		setRun({ index: 0, count: cues.length, controller });
		try {
			const folder = await ensureVoiceFolder();
			if (!folder) throw new Error("There's no folder for the spoken cues.");
			const outcome = await speakCues({
				editor,
				cues,
				choice,
				folder,
				trackName,
				signal: controller.signal,
				onProgress: ({ index, count }) => setRun({ index, count, controller }),
			});
			setResult(outcome);
			const placed = outcome.spoken + outcome.reused;
			if (outcome.cancelled) {
				toast(`Stopped: ${placed} of ${cues.length} cues are on the timeline`);
			} else {
				toast.success(
					`${placed} cues on the "${trackName}" track${
						outcome.reused > 0 ? `, ${outcome.reused} spoken before` : ""
					}`,
				);
			}
		} catch (reason) {
			toast.error("Speaking the subtitles stopped", {
				description: `${String(reason)} The cues spoken so far are on the timeline.`,
			});
		} finally {
			setRun(null);
			if (choice.provider === "elevenlabs") {
				refreshQuota({ provider: choice.provider });
			}
		}
	};

	return { run, result, clearResult: () => setResult(null), speak };
}
