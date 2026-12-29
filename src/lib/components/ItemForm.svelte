<script lang="ts">
	import { CircleExclamationPoint, ImagePlus, ScanLine, Save } from '@lucide/svelte';
	import { ITEM_STATUSES, MAX_ITEM_QUANTITY, STATUS_LABELS } from '$lib/constants';
	import ScannerDialog from './ScannerDialog.svelte';

	interface FormOptions {
		categories: Array<{ id: string; name: string }>;
		locations: Array<{ id: string; label: string }>;
		parentItems: Array<{ id: string; label: string }>;
	}
	interface InitialValues {
		name?: string;
		quantity?: string;
		categoryId?: string;
		status?: string;
		usageLocationId?: string;
		storageLocationId?: string;
		parentItemId?: string;
		manufacturer?: string;
		model?: string;
		serialNumber?: string;
		barcode?: string;
		notes?: string;
	}

	let {
		options,
		initial = null,
		error = '',
		allowPhotos = false,
		submitLabel = 'Save item',
		cancelHref = '/items'
	}: {
		options: FormOptions;
		initial?: InitialValues | null;
		error?: string;
		allowPhotos?: boolean;
		submitLabel?: string;
		cancelHref?: string;
	} = $props();

	// svelte-ignore state_referenced_locally
	const init = initial ?? {};

	let name = $state(init.name ?? '');
	let quantity = $state(init.quantity ?? '1');
	let categoryId = $state(init.categoryId ?? '');
	let status = $state(init.status ?? 'stored');
	let usageLocationId = $state(init.usageLocationId ?? '');
	let storageLocationId = $state(init.storageLocationId ?? '');
	let parentItemId = $state(init.parentItemId ?? '');
	let manufacturer = $state(init.manufacturer ?? '');
	let model = $state(init.model ?? '');
	let serialNumber = $state(init.serialNumber ?? '');
	let barcode = $state(init.barcode ?? '');
	let notes = $state(init.notes ?? '');
	let scannerOpen = $state(false);

	function onDetected(text: string) {
		barcode = text;
		scannerOpen = false;
	}
</script>

<form method="POST" enctype="multipart/form-data" class="space-y-5">
	{#if error}
		<div class="alert alert-error" role="alert">
			<CircleExclamationPoint size={17} aria-hidden="true" />
			<span>{error}</span>
		</div>
	{/if}

	<section class="card p-5 sm:p-6">
		<h2 class="section-title mb-4">Basics</h2>
		<div class="grid gap-4 sm:grid-cols-2">
			<div class="sm:col-span-2">
				<label class="label" for="item-name">Name <span class="text-danger">*</span></label>
				<!-- svelte-ignore a11y_autofocus -->
				<input
					id="item-name"
					name="name"
					class="input"
					bind:value={name}
					maxlength="120"
					placeholder="e.g. Dell PowerEdge R720"
					required
					autofocus
				/>
			</div>
			<div>
				<label class="label" for="item-category">Category <span class="text-danger">*</span></label>
				<select id="item-category" name="categoryId" class="select" bind:value={categoryId} required>
					<option value="" disabled>Select category…</option>
					{#each options.categories as category}
						<option value={category.id}>{category.name}</option>
					{/each}
				</select>
			</div>
			<div>
				<label class="label" for="item-status">Status <span class="text-danger">*</span></label>
				<select id="item-status" name="status" class="select" bind:value={status} required>
					{#each ITEM_STATUSES as itemStatus}
						<option value={itemStatus}>{STATUS_LABELS[itemStatus]}</option>
					{/each}
				</select>
			</div>
			<div>
				<label class="label" for="item-quantity">Quantity <span class="text-danger">*</span></label>
				<input
					id="item-quantity"
					name="quantity"
					type="number"
					class="input"
					min="1"
					max={MAX_ITEM_QUANTITY}
					step="1"
					inputmode="numeric"
					value={quantity}
					oninput={(event) => (quantity = event.currentTarget.value)}
					required
				/>
				<p class="hint">How many identical units this item represents.</p>
			</div>
		</div>
	</section>

	<section class="card p-5 sm:p-6">
		<h2 class="section-title">Where is it?</h2>
		<p class="mt-1 text-xs text-muted">
			Usage and storage locations are independent. Leave either empty if it does not apply.
		</p>
		<div class="mt-4 grid gap-4 sm:grid-cols-2">
			<div>
				<label class="label" for="item-usage">Usage location</label>
				<select id="item-usage" name="usageLocationId" class="select" bind:value={usageLocationId}>
					<option value="">— None —</option>
					{#each options.locations as location}
						<option value={location.id}>{location.label}</option>
					{/each}
				</select>
				<p class="hint">Where it is actively used, e.g. “Office / Rack 1”.</p>
			</div>
			<div>
				<label class="label" for="item-storage">Storage location</label>
				<select
					id="item-storage"
					name="storageLocationId"
					class="select"
					bind:value={storageLocationId}
				>
					<option value="">— None —</option>
					{#each options.locations as location}
						<option value={location.id}>{location.label}</option>
					{/each}
				</select>
				<p class="hint">Where it is kept when stored, e.g. “Basement / Shelf 2 / Box A”.</p>
			</div>
			<div class="sm:col-span-2">
				<label class="label" for="item-parent">Installed in (optional)</label>
				<select id="item-parent" name="parentItemId" class="select" bind:value={parentItemId}>
					<option value="">— Not installed in another item —</option>
					{#each options.parentItems as parent}
						<option value={parent.id}>{parent.label}</option>
					{/each}
				</select>
				<p class="hint">
					Use this for components, e.g. RAM installed in a server. The parent shows them under
					“Components”.
				</p>
			</div>
		</div>
		<p class="mt-3 text-xs text-faint">
			Missing a location? <a class="text-accent hover:underline" href="/locations">Manage locations</a>
		</p>
	</section>

	<section class="card p-5 sm:p-6">
		<h2 class="section-title">Hardware details</h2>
		<div class="mt-4 grid gap-4 sm:grid-cols-2">
			<div>
				<label class="label" for="item-manufacturer">Manufacturer</label>
				<input
					id="item-manufacturer"
					name="manufacturer"
					class="input"
					bind:value={manufacturer}
					maxlength="100"
					placeholder="e.g. Dell"
				/>
			</div>
			<div>
				<label class="label" for="item-model">Model</label>
				<input
					id="item-model"
					name="model"
					class="input"
					bind:value={model}
					maxlength="100"
					placeholder="e.g. PowerEdge R720"
				/>
			</div>
			<div>
				<label class="label" for="item-serial">Serial number</label>
				<input
					id="item-serial"
					name="serialNumber"
					class="input mono"
					bind:value={serialNumber}
					maxlength="120"
					autocapitalize="characters"
					autocomplete="off"
					spellcheck="false"
				/>
			</div>
			<div>
				<label class="label" for="item-barcode">Barcode / QR value</label>
				<div class="flex gap-2">
					<input
						id="item-barcode"
						name="barcode"
						class="input mono min-w-0 flex-1"
						bind:value={barcode}
						maxlength="200"
						autocomplete="off"
						autocapitalize="off"
						spellcheck="false"
						placeholder="Scan or type a code"
					/>
					<button
						class="btn btn-secondary"
						type="button"
						onclick={() => (scannerOpen = true)}
						aria-label="Scan barcode"
					>
						<ScanLine size={17} aria-hidden="true" /> Scan
					</button>
				</div>
			</div>
			<div class="sm:col-span-2">
				<label class="label" for="item-notes">Notes</label>
				<textarea
					id="item-notes"
					name="notes"
					class="textarea"
					bind:value={notes}
					maxlength="5000"
					placeholder="Configuration, purchase info, quirks, anything useful…"
				></textarea>
			</div>
		</div>
	</section>

	{#if allowPhotos}
		<section class="card p-5 sm:p-6">
			<h2 class="section-title flex items-center gap-2">
				<ImagePlus size={18} class="text-accent" aria-hidden="true" /> Photos
			</h2>
			<p class="mt-1 text-xs text-muted">
				Add up to 8 photos. The first photo becomes the cover image. JPEG, PNG, WebP or HEIC, max.
				12 MB each.
			</p>
			<input
				class="input mt-3 file:mr-3 file:rounded-md file:border-0 file:bg-surface-2 file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-fg"
				type="file"
				name="photos"
				accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/*"
				multiple
			/>
		</section>
	{/if}

	<div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
		<a href={cancelHref} class="btn btn-ghost">Cancel</a>
		<button class="btn btn-primary" type="submit">
			<Save size={16} aria-hidden="true" /> {submitLabel}
		</button>
	</div>
</form>

<ScannerDialog open={scannerOpen} onClose={() => (scannerOpen = false)} {onDetected} />
