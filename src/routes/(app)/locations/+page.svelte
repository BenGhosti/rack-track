<script lang="ts">
	import {
		CircleCheck,
		CircleExclamationPoint,
		CornerDownRight,
		FolderTree,
		MapPin,
		Plus,
		Trash
	} from '@lucide/svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const indentClasses = ['pl-3', 'pl-8', 'pl-13', 'pl-18', 'pl-23', 'pl-28'];

	const errorMessage = $derived(form && 'error' in form ? form.error : '');
	const createName = $derived(
		form && form.action === 'create' && 'values' in form ? (form.values?.name ?? '') : ''
	);
	const createParent = $derived(
		form && form.action === 'create' && 'values' in form ? (form.values?.parentId ?? '') : ''
	);

	function isUpdateOpen(row: (typeof data.rows)[number]): boolean {
		return Boolean(form && form.action === 'update' && 'editId' in form && form.editId === row.id);
	}

	function updateName(row: (typeof data.rows)[number]): string {
		if (
			form &&
			form.action === 'update' &&
			'editId' in form &&
			form.editId === row.id &&
			'values' in form
		) {
			return form.values?.name ?? row.name;
		}
		return row.name;
	}

	function updateParent(row: (typeof data.rows)[number]): string {
		if (
			form &&
			form.action === 'update' &&
			'editId' in form &&
			form.editId === row.id &&
			'values' in form
		) {
			return form.values?.parentId ?? '';
		}
		return row.parentId ?? '';
	}
</script>

<svelte:head>
	<title>Locations · RackTrack</title>
</svelte:head>

<div class="mx-auto max-w-4xl space-y-5">
	<div>
		<p class="mono text-xs font-semibold uppercase tracking-[0.2em] text-accent">Places</p>
		<h1 class="page-title mt-1">Locations</h1>
		<p class="page-subtitle mt-1">
			Build an optional tree — e.g. Basement → Shelf 2 → Box A, or simply “Rack 1”. Items can have
			separate usage and storage locations.
		</p>
	</div>

	{#if data.notice}
		<div class="alert alert-success" role="status">
			<CircleCheck size={16} aria-hidden="true" /> {data.notice}
		</div>
	{/if}
	{#if errorMessage}
		<div class="alert alert-error" role="alert">
			<CircleExclamationPoint size={16} aria-hidden="true" /> {errorMessage}
		</div>
	{/if}

	<section class="card p-5 sm:p-6">
		<h2 class="section-title">Add location</h2>
		<form method="POST" action="?/create" class="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
			<div>
				<label class="label" for="new-location-name">Name</label>
				<input
					id="new-location-name"
					name="name"
					class="input"
					value={createName}
					placeholder="e.g. Rack 1 or Shelf 2"
					maxlength="60"
					required
				/>
			</div>
			<div>
				<label class="label" for="new-location-parent">Parent location (optional)</label>
				<select id="new-location-parent" name="parentId" class="select" value={createParent}>
					<option value="">— Top level —</option>
					{#each data.parentOptions as option}
						<option value={option.id}>{option.label}</option>
					{/each}
				</select>
			</div>
			<button class="btn btn-primary" type="submit">
				<Plus size={16} aria-hidden="true" /> Add
			</button>
		</form>
	</section>

	<section class="card overflow-hidden">
		<div class="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
			<div>
				<h2 class="section-title">Location tree</h2>
				<p class="text-xs text-faint">
					{data.rows.length} {data.rows.length === 1 ? 'location' : 'locations'}
				</p>
			</div>
			<FolderTree size={19} class="text-faint" aria-hidden="true" />
		</div>

		{#if data.rows.length === 0}
			<div class="flex flex-col items-center px-6 py-12 text-center">
				<div class="flex h-14 w-14 items-center justify-center rounded-2xl bg-surface-2 text-accent">
					<MapPin size={26} aria-hidden="true" />
				</div>
				<h3 class="font-display mt-4 text-lg font-semibold">No locations yet</h3>
				<p class="mt-1 max-w-md text-sm text-muted">
					Add a location above, then assign items to it as usage or storage location. Locations
					can be nested as deep as you like — or stay completely flat.
				</p>
			</div>
		{:else}
			<ul class="divide-y divide-line/70">
				{#each data.rows as row (row.id)}
					{@const indent = indentClasses[Math.min(row.depth, indentClasses.length - 1)]}
					<li class="{indent} pr-3 sm:pr-5" data-location-name={row.name}>
						<div class="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
							<div class="flex min-w-0 flex-1 items-center gap-2">
								{#if row.depth === 0}
									<span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
										<MapPin size={16} aria-hidden="true" />
									</span>
								{:else}
									<CornerDownRight size={15} class="shrink-0 text-faint" aria-hidden="true" />
								{/if}
								<div class="min-w-0">
									<p class="truncate text-sm font-semibold">{row.name}</p>
									<p class="truncate text-[11px] text-faint">
										{row.usageCount} in use · {row.storageCount} stored{#if row.childCount > 0}
											· {row.childCount} sub-location{row.childCount === 1 ? '' : 's'}{/if}
									</p>
								</div>
							</div>

							<details class="location-edit" open={isUpdateOpen(row) || undefined}>
								<summary class="btn btn-ghost btn-sm">Edit</summary>
								<div class="mt-2 space-y-3 rounded-xl border border-line bg-surface-2/40 p-3.5">
									<form method="POST" action="?/update" class="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
										<input type="hidden" name="id" value={row.id} />
										<div>
											<label class="label" for={`edit-name-${row.id}`}>Name</label>
											<input
												id={`edit-name-${row.id}`}
												name="name"
												class="input input-sm"
												value={updateName(row)}
												maxlength="60"
												required
											/>
										</div>
										<div>
											<label class="label" for={`edit-parent-${row.id}`}>Parent location</label>
											<select
												id={`edit-parent-${row.id}`}
												name="parentId"
												class="select input-sm"
												value={updateParent(row)}
											>
												<option value="">— Top level —</option>
												{#each row.allowedParents as option}
													<option value={option.id}>{option.label}</option>
												{/each}
											</select>
										</div>
										<button class="btn btn-primary btn-sm" type="submit">Save</button>
									</form>
									<form
										method="POST"
										action="?/delete"
										onsubmit={(event) => {
											if (!window.confirm(`Delete location "${row.name}"?`)) event.preventDefault();
										}}
									>
										<input type="hidden" name="id" value={row.id} />
										<button class="btn btn-danger btn-sm" type="submit">
											<Trash size={14} aria-hidden="true" /> Delete location
										</button>
										<p class="mt-1.5 text-[11px] text-faint">
											Only possible if no items or sub-locations use this location.
										</p>
									</form>
								</div>
							</details>
						</div>
					</li>
				{/each}
			</ul>
		{/if}
	</section>
</div>

<style>
	.location-edit > summary {
		list-style: none;
	}
	.location-edit > summary::-webkit-details-marker {
		display: none;
	}
</style>
