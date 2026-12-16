<script lang="ts">
	import {
		Camera,
		CircleExclamationPoint,
		Image as ImageIcon,
		LoaderCircle,
		RefreshCw,
		Search,
		Zap
	} from '@lucide/svelte';
	import { onMount } from 'svelte';

	let { onDetected }: { onDetected: (text: string) => void } = $props();

	interface NativeDetection {
		rawValue: string;
		format?: string;
	}
	interface NativeDetector {
		detect(source: CanvasImageSource | ImageBitmapSource): Promise<NativeDetection[]>;
	}
	interface NativeDetectorCtor {
		new (options?: { formats?: string[] }): NativeDetector;
		getSupportedFormats?: () => Promise<string[]>;
	}
	interface ZxingControls {
		stop: () => void;
	}

	const NATIVE_FORMATS = [
		'qr_code',
		'ean_13',
		'ean_8',
		'upc_a',
		'upc_e',
		'code_128',
		'code_39',
		'itf'
	];

	let videoEl: HTMLVideoElement | undefined = $state();
	let statusText = $state('Starting camera…');
	let error = $state('');
	let cameraActive = $state(false);
	let torchSupported = $state(false);
	let torchOn = $state(false);
	let manualCode = $state('');
	let imageBusy = $state(false);

	let stream: MediaStream | null = null;
	let zxingControls: ZxingControls | null = null;
	let nativeDetector: NativeDetector | null = null;
	let torchToggle: ((on: boolean) => Promise<void>) | null = null;
	let loopStopped = false;
	let finished = false;
	let destroyed = false;
	let cameraGeneration = 0;

	function getNativeCtor(): NativeDetectorCtor | null {
		if (typeof window === 'undefined') return null;
		const ctor = (window as unknown as { BarcodeDetector?: NativeDetectorCtor }).BarcodeDetector;
		return typeof ctor === 'function' ? ctor : null;
	}

	async function createNativeDetector(): Promise<NativeDetector | null> {
		const Ctor = getNativeCtor();
		if (!Ctor) return null;
		try {
			let formats = NATIVE_FORMATS;
			if (typeof Ctor.getSupportedFormats === 'function') {
				const supported = await Ctor.getSupportedFormats();
				const filtered = NATIVE_FORMATS.filter((format) => supported.includes(format));
				if (filtered.length > 0) formats = filtered;
			}
			return new Ctor({ formats });
		} catch {
			try {
				return new Ctor();
			} catch {
				return null;
			}
		}
	}

	function cameraErrorMessage(err: unknown): string {
		const name = err instanceof Error ? err.name : '';
		if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
			return 'Camera permission was denied. Allow camera access in your browser, or use a photo or manual entry below.';
		}
		if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
			return 'No camera was found on this device. Use a photo or enter the code manually.';
		}
		if (name === 'NotReadableError' || name === 'TrackStartError') {
			return 'The camera is currently in use by another app. Close it and try again, or use a photo instead.';
		}
		if (name === 'OverconstrainedError') {
			return 'No suitable camera was found. Use a photo or enter the code manually.';
		}
		return 'Camera could not be started. Use a photo or enter the code manually.';
	}

	function stopAll(): void {
		loopStopped = true;
		if (zxingControls) {
			try {
				zxingControls.stop();
			} catch {
				// ignore
			}
			zxingControls = null;
		}
		if (stream) {
			for (const track of stream.getTracks()) {
				try {
					track.stop();
				} catch {
					// ignore
				}
			}
			stream = null;
		}
		if (videoEl?.srcObject) {
			const active = videoEl.srcObject;
			if (active instanceof MediaStream) {
				for (const track of active.getTracks()) {
					try {
						track.stop();
					} catch {
						// ignore
					}
				}
			}
			videoEl.srcObject = null;
		}
		if (!destroyed) cameraActive = false;
	}

	function handleDetected(text: string): void {
		const value = text.trim();
		if (!value || finished) return;
		finished = true;
		stopAll();
		try {
			navigator.vibrate?.(50);
		} catch {
			// ignore
		}
		onDetected(value);
	}

	function setupTorch(): void {
		torchSupported = false;
		torchToggle = null;
		const media = videoEl?.srcObject;
		if (!(media instanceof MediaStream)) return;
		const track = media.getVideoTracks()[0];
		if (!track) return;
		try {
			const capabilities =
				typeof track.getCapabilities === 'function'
					? (track.getCapabilities() as MediaTrackCapabilities & { torch?: boolean })
					: null;
			if (capabilities?.torch) {
				torchSupported = true;
				torchToggle = async (on: boolean): Promise<void> => {
					await track.applyConstraints({
						advanced: [{ torch: on } as unknown as MediaTrackConstraintSet]
					});
				};
			}
		} catch {
			// Torch is optional.
		}
	}

	async function startNativeCamera(detector: NativeDetector, generation: number): Promise<void> {
		if (!videoEl) throw new Error('Video element unavailable');
		const media = await navigator.mediaDevices.getUserMedia({
			video: { facingMode: { ideal: 'environment' } },
			audio: false
		});
		if (destroyed || finished || generation !== cameraGeneration) {
			for (const track of media.getTracks()) track.stop();
			return;
		}
		stream = media;
		videoEl.srcObject = media;
		await videoEl.play();
		loopStopped = false;
		void (async () => {
			while (!loopStopped && !finished && !destroyed && generation === cameraGeneration) {
				if (videoEl && videoEl.readyState >= 2) {
					try {
						const codes = await detector.detect(videoEl);
						const value = codes.find((code) => code.rawValue?.trim())?.rawValue;
						if (value) {
							handleDetected(value);
							return;
						}
					} catch {
						// Ignore individual frame failures and keep scanning.
					}
				}
				await new Promise((resolve) => setTimeout(resolve, 180));
			}
		})();
	}

	async function startZxingCamera(generation: number): Promise<void> {
		if (!videoEl) throw new Error('Video element unavailable');
		const { BrowserMultiFormatReader } = await import('@zxing/browser');
		if (destroyed || finished || generation !== cameraGeneration) return;
		const reader = new BrowserMultiFormatReader();
		const controls = await reader.decodeFromConstraints(
			{ video: { facingMode: { ideal: 'environment' } }, audio: false },
			videoEl,
			(result) => {
				if (result && !finished && generation === cameraGeneration) {
					const text = result.getText();
					if (text?.trim()) handleDetected(text);
				}
			}
		);
		if (destroyed || finished || generation !== cameraGeneration) {
			try {
				controls.stop();
			} catch {
				// ignore
			}
			return;
		}
		zxingControls = controls;
	}

	async function startCamera(): Promise<void> {
		const generation = ++cameraGeneration;
		error = '';
		statusText = 'Starting camera…';
		cameraActive = false;
		finished = false;
		loopStopped = false;
		torchSupported = false;
		torchOn = false;

		if (!navigator.mediaDevices?.getUserMedia) {
			statusText = '';
			error =
				'Live camera scanning needs HTTPS and a supported browser. Use a photo or enter the code manually.';
			return;
		}

		try {
			if (!nativeDetector) nativeDetector = await createNativeDetector();
			if (destroyed || generation !== cameraGeneration) return;
			if (nativeDetector) await startNativeCamera(nativeDetector, generation);
			else await startZxingCamera(generation);
			if (destroyed || generation !== cameraGeneration) return;
			cameraActive = true;
			statusText = '';
			setupTorch();
		} catch (err) {
			// A stale camera attempt (e.g. the user picked a photo meanwhile) must not overwrite UI state.
			if (generation !== cameraGeneration) return;
			stopAll();
			statusText = '';
			if (!destroyed) error = cameraErrorMessage(err);
		}
	}

	function retryCamera(): void {
		stopAll();
		void startCamera();
	}

	async function toggleTorch(): Promise<void> {
		if (!torchToggle) return;
		const next = !torchOn;
		try {
			await torchToggle(next);
			torchOn = next;
		} catch {
			error = 'The torch is not available on this camera.';
		}
	}

	/**
	 * QR-only decoder (jsQR) with white padding, optional binarization and optional nearest-neighbor
	 * upscaling. More tolerant than ZXing for certain QR masks and typical phone photos of labels.
	 */
	async function decodeQrWithJsQr(image: HTMLImageElement): Promise<string> {
		const { default: jsQR } = await import('jsqr');
		const naturalWidth = image.naturalWidth || 1;
		const naturalHeight = image.naturalHeight || 1;
		const naturalMax = Math.max(naturalWidth, naturalHeight);
		const attempts: Array<{ target: number; threshold: boolean; smoothing: boolean }> = [
			{ target: naturalMax, threshold: false, smoothing: true },
			{ target: naturalMax, threshold: true, smoothing: true },
			{ target: Math.min(1800, naturalMax * 3), threshold: true, smoothing: false },
			{ target: 1200, threshold: true, smoothing: true }
		];
		for (const attempt of attempts) {
			const scale = Math.max(0.05, attempt.target / naturalMax);
			const drawWidth = Math.max(1, Math.round(naturalWidth * scale));
			const drawHeight = Math.max(1, Math.round(naturalHeight * scale));
			const padding = Math.max(24, Math.round(Math.max(drawWidth, drawHeight) * 0.06));
			const canvas = document.createElement('canvas');
			canvas.width = drawWidth + padding * 2;
			canvas.height = drawHeight + padding * 2;
			const context = canvas.getContext('2d', { willReadFrequently: true });
			if (!context) continue;
			context.fillStyle = '#ffffff';
			context.fillRect(0, 0, canvas.width, canvas.height);
			context.imageSmoothingEnabled = attempt.smoothing;
			context.drawImage(image, padding, padding, drawWidth, drawHeight);
			let imageData: ImageData;
			try {
				imageData = context.getImageData(0, 0, canvas.width, canvas.height);
			} catch {
				continue;
			}
			if (attempt.threshold) {
				const data = imageData.data;
				for (let i = 0; i < data.length; i += 4) {
					const luminance = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
					const value = luminance < 150 ? 0 : 255;
					data[i] = value;
					data[i + 1] = value;
					data[i + 2] = value;
					data[i + 3] = 255;
				}
			}
			try {
				const result = jsQR(imageData.data, imageData.width, imageData.height, {
					inversionAttempts: 'attemptBoth'
				});
				if (result?.data?.trim()) return result.data;
			} catch {
				// try next preprocessing variant
			}
		}
		return '';
	}

	async function decodeImageWithZxing(url: string): Promise<string> {
		const image = new Image();
		image.decoding = 'async';
		await new Promise<void>((resolve, reject) => {
			image.onload = () => resolve();
			image.onerror = () => reject(new Error('Image could not be loaded'));
			image.src = url;
			if (image.complete && image.naturalWidth > 0) resolve();
		});
		try {
			await image.decode?.();
		} catch {
			// decode() is best-effort; the image is already loaded via onload.
		}
		// QR first with jsQR (robust across QR masks), then ZXing for all barcode formats.
		try {
			const qrText = await decodeQrWithJsQr(image);
			if (qrText.trim()) return qrText;
		} catch {
			// fall through to ZXing
		}
		const { BrowserMultiFormatReader } = await import('@zxing/browser');
		const reader = new BrowserMultiFormatReader();

		const decodeCanvas = (targetMax: number, threshold: boolean, smoothing = true): string => {
			const naturalWidth = image.naturalWidth || 1;
			const naturalHeight = image.naturalHeight || 1;
			const naturalMax = Math.max(naturalWidth, naturalHeight);
			const scale = Math.max(0.05, targetMax / naturalMax);
			const drawWidth = Math.max(1, Math.round(naturalWidth * scale));
			const drawHeight = Math.max(1, Math.round(naturalHeight * scale));
			const padding = Math.max(24, Math.round(Math.max(drawWidth, drawHeight) * 0.06));
			const canvas = document.createElement('canvas');
			canvas.width = drawWidth + padding * 2;
			canvas.height = drawHeight + padding * 2;
			const context = canvas.getContext('2d', { willReadFrequently: true });
			if (!context) return '';
			// Opaque white background: handles QR PNGs with transparent "light" modules.
			context.fillStyle = '#ffffff';
			context.fillRect(0, 0, canvas.width, canvas.height);
			context.imageSmoothingEnabled = smoothing;
			context.imageSmoothingQuality = 'high';
			context.drawImage(image, padding, padding, drawWidth, drawHeight);
			if (threshold) {
				// Binarize to pure black/white. This removes anti-aliasing artifacts from scaled QR images
				// and improves contrast on typical phone photos of labels.
				try {
					const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
					const data = pixels.data;
					for (let i = 0; i < data.length; i += 4) {
						const luminance = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
						const value = luminance < 150 ? 0 : 255;
						data[i] = value;
						data[i + 1] = value;
						data[i + 2] = value;
						data[i + 3] = 255;
					}
					context.putImageData(pixels, 0, 0);
				} catch {
					// If pixel access fails (e.g. tainted canvas), continue with the unmodified canvas.
				}
			}
			try {
				return reader.decodeFromCanvas(canvas)?.getText() ?? '';
			} catch {
				return '';
			}
		};

		// Try padded white-background canvases. Smooth resizing suits camera photos; nearest-neighbor
		// upscaling + binarization preserves crisp module edges of screenshots/generated QR images.
		const naturalMax = Math.max(image.naturalWidth || 1, image.naturalHeight || 1);
		const crispMax = Math.min(1800, naturalMax * 3);
		const attempts: Array<[number, boolean, boolean]> = [
			[naturalMax, false, true],
			[crispMax, false, false],
			[crispMax, true, false],
			[naturalMax, true, true],
			[720, true, true],
			[1200, true, true],
			[1800, true, true]
		];
		for (const [targetMax, threshold, smoothing] of attempts) {
			const text = decodeCanvas(targetMax, threshold, smoothing);
			if (text.trim()) return text;
		}
		return '';
	}

	async function onPhotoSelected(event: Event): Promise<void> {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		// Cancel any in-flight camera startup so it cannot interfere with photo decoding.
		cameraGeneration += 1;
		stopAll();
		statusText = '';
		error = '';
		imageBusy = true;
		const url = URL.createObjectURL(file);
		try {
			let text = '';
			try {
				const detector = nativeDetector ?? (await createNativeDetector());
				if (detector) {
					const bitmap = await createImageBitmap(file);
					try {
						const codes = await detector.detect(bitmap);
						text = codes.find((code) => code.rawValue?.trim())?.rawValue ?? '';
					} finally {
						bitmap.close();
					}
				}
			} catch {
				text = '';
			}
			if (!text) {
				text = await decodeImageWithZxing(url);
			}
			if (text.trim()) handleDetected(text);
			else if (!destroyed) error = 'No barcode or QR code found in that image. Try a sharper photo.';
		} catch {
			if (!destroyed) error = 'No barcode or QR code found in that image. Try a sharper photo.';
		} finally {
			URL.revokeObjectURL(url);
			if (!destroyed) imageBusy = false;
		}
	}

	function submitManual(): void {
		if (manualCode.trim()) handleDetected(manualCode);
	}

	onMount(() => {
		void startCamera();
		return () => {
			destroyed = true;
			stopAll();
		};
	});
</script>

<div class="space-y-3.5">
	<div class="relative aspect-[4/3] overflow-hidden rounded-xl border border-line bg-black sm:aspect-video">
		<!-- svelte-ignore a11y_media_has_caption -->
		<video
			bind:this={videoEl}
			class="h-full w-full object-cover transition-opacity {cameraActive ? 'opacity-100' : 'opacity-0'}"
			muted
			playsinline
			aria-label="Camera preview"
		></video>

		{#if cameraActive}
			<div class="pointer-events-none absolute inset-0 flex items-center justify-center">
				<div class="scan-reticle relative h-44 w-72 max-w-[75%] sm:h-52 sm:w-80">
					<span class="corner corner-tl"></span>
					<span class="corner corner-tr"></span>
					<span class="corner corner-bl"></span>
					<span class="corner corner-br"></span>
					<div class="scan-line"></div>
				</div>
			</div>
			<span class="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/65 px-3 py-1 text-xs font-medium text-white backdrop-blur">
				Hold the barcode or QR code inside the frame
			</span>
		{:else}
			<div class="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
				{#if statusText}
					<LoaderCircle class="animate-spin text-accent" size={28} aria-hidden="true" />
					<p class="text-sm text-white/80">{statusText}</p>
				{:else}
					<div class="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/10 text-white/80">
						<Camera size={24} aria-hidden="true" />
					</div>
					<p class="max-w-sm text-sm leading-relaxed text-white/75">
						{error || 'Camera is not active.'}
					</p>
				{/if}
			</div>
		{/if}
	</div>

	{#if cameraActive && error}
		<div class="alert alert-error" role="alert">
			<CircleExclamationPoint size={16} aria-hidden="true" />
			<span>{error}</span>
		</div>
	{/if}

	<div class="flex flex-wrap items-center gap-2">
		{#if cameraActive && torchSupported}
			<button class="btn btn-secondary btn-sm" type="button" onclick={toggleTorch}>
				<Zap size={15} aria-hidden="true" /> {torchOn ? 'Turn torch off' : 'Turn torch on'}
			</button>
		{/if}
		{#if !cameraActive}
			<button class="btn btn-secondary btn-sm" type="button" onclick={retryCamera}>
				<RefreshCw size={15} aria-hidden="true" /> Try camera again
			</button>
		{/if}
		<label class="btn btn-secondary btn-sm cursor-pointer {imageBusy ? 'opacity-60' : ''}">
			{#if imageBusy}
				<LoaderCircle class="animate-spin" size={15} aria-hidden="true" /> Reading photo…
			{:else}
				<ImageIcon size={15} aria-hidden="true" /> Use a photo
			{/if}
			<input
				class="sr-only"
				type="file"
				accept="image/*"
				onchange={onPhotoSelected}
				disabled={imageBusy}
				aria-label="Choose a photo containing a barcode or QR code"
			/>
		</label>
	</div>

	<form
		class="flex gap-2"
		onsubmit={(event) => {
			event.preventDefault();
			submitManual();
		}}
	>
		<label class="sr-only" for="scanner-manual">Barcode, QR text or item ID</label>
		<input
			id="scanner-manual"
			class="input min-w-0 flex-1"
			bind:value={manualCode}
			placeholder="Barcode, QR text or item ID"
			autocomplete="off"
			autocapitalize="off"
			autocorrect="off"
			spellcheck="false"
		/>
		<button class="btn btn-primary" type="submit" disabled={!manualCode.trim()}>
			<Search size={16} aria-hidden="true" /> Look up
		</button>
	</form>

	<p class="text-xs text-faint">
		Scanning runs entirely on this device. Camera frames are never uploaded or stored.
	</p>
</div>

<style>
	.scan-reticle {
		border-radius: 0.75rem;
		background: linear-gradient(
			to bottom,
			transparent 0%,
			color-mix(in srgb, var(--accent) 28%, transparent) 50%,
			transparent 100%
		);
		background-size: 100% 35%;
		background-repeat: no-repeat;
		animation: scan-sweep 2.4s ease-in-out infinite;
	}

	.corner {
		position: absolute;
		width: 1.5rem;
		height: 1.5rem;
		border-color: var(--accent);
		border-style: solid;
		border-width: 0;
	}

	.corner-tl {
		top: -1px;
		left: -1px;
		border-top-width: 3px;
		border-left-width: 3px;
		border-top-left-radius: 0.6rem;
	}

	.corner-tr {
		top: -1px;
		right: -1px;
		border-top-width: 3px;
		border-right-width: 3px;
		border-top-right-radius: 0.6rem;
	}

	.corner-bl {
		bottom: -1px;
		left: -1px;
		border-bottom-width: 3px;
		border-left-width: 3px;
		border-bottom-left-radius: 0.6rem;
	}

	.corner-br {
		bottom: -1px;
		right: -1px;
		border-bottom-width: 3px;
		border-right-width: 3px;
		border-bottom-right-radius: 0.6rem;
	}

	@keyframes scan-sweep {
		0%,
		100% {
			background-position: 0 -30%;
		}
		50% {
			background-position: 0 130%;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.scan-reticle {
			animation: none;
			background: transparent;
		}
	}
</style>
