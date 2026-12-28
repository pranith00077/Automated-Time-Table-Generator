export function filterRowsByBranch(rows, branchId) {
  if (!branchId) return []
  return (rows ?? []).filter((row) => String(row.branch_id) === String(branchId))
}

export function createRequestGate() {
  let latestRequest = 0
  return {
    begin: () => { latestRequest += 1; return latestRequest },
    isCurrent: (requestId) => requestId === latestRequest,
  }
}

export function resetBranchDraft(emptyForm) {
  return {
    form: { ...emptyForm },
    selectedRecordId: null,
    isOpen: false,
    message: null,
  }
}

export function valuesForSelectedBranch(values, branchId) {
  if (!branchId) throw new Error('Select a branch before saving this record.')
  return { ...values, branch_id: String(branchId) }
}

export async function assertRecordInBranch(client, table, id, branchId, recordLabel) {
  if (!branchId) throw new Error(`Select a branch before changing a ${recordLabel}.`)
  const { data, error } = await client.from(table)
    .select('id, branch_id').eq('id', id).maybeSingle()
  if (error) throw new Error(`Could not verify ${recordLabel} branch: ${error.message}`)
  if (!data || String(data.branch_id) !== String(branchId)) {
    throw new Error(`This ${recordLabel} does not belong to the selected branch. No changes were made.`)
  }
}

export async function updateBranchRecord(client, table, id, branchId, values, recordLabel) {
  await assertRecordInBranch(client, table, id, branchId, recordLabel)
  const { data, error } = await client.from(table).update(values)
    .eq('id', id).eq('branch_id', branchId).select('id').maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) throw new Error(`This ${recordLabel} no longer belongs to the selected branch. No changes were made.`)
}

export async function deleteBranchRecord(client, table, id, branchId, recordLabel) {
  await assertRecordInBranch(client, table, id, branchId, recordLabel)
  const { data, error } = await client.from(table).delete()
    .eq('id', id).eq('branch_id', branchId).select('id').maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) throw new Error(`This ${recordLabel} no longer belongs to the selected branch. It was not deleted.`)
}
