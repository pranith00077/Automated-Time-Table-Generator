import { supabase } from './supabase.js'

export async function getClassrooms() {
  const { data, error } = await supabase
    .from('classrooms')
    .select('id, room_code, room_name, room_type, capacity, is_active, created_at')
    .order('room_code')

  if (error) throw new Error(error.message)
  return data ?? []
}

export async function saveClassroom(values, id = null) {
  const roomType = String(values.room_type ?? '').trim().toLowerCase()
  if (!['classroom', 'lab'].includes(roomType)) throw new Error('Room type must be Classroom or Lab.')

  const roomCode = String(values.room_code ?? '').trim()
  const roomName = String(values.room_name ?? '').trim()
  const capacity = Number(values.capacity)
  if (!roomCode || !roomName) throw new Error('Room code and room name are required.')
  if (!Number.isInteger(capacity) || capacity <= 0) throw new Error('Capacity must be a positive whole number.')

  const { data: existing, error: lookupError } = await supabase
    .from('classrooms')
    .select('id, room_code')
  if (lookupError) throw new Error(lookupError.message)
  const duplicate = (existing ?? []).some((room) => (
    room.id !== id && room.room_code?.trim().toLowerCase() === roomCode.toLowerCase()
  ))
  if (duplicate) throw new Error('A room with this room code already exists.')

  const roomValues = { room_code: roomCode, room_name: roomName, room_type: roomType, capacity, is_active: Boolean(values.is_active) }
  const result = id
    ? await supabase.from('classrooms').update(roomValues).eq('id', id)
    : await supabase.from('classrooms').insert(roomValues)
  if (result.error) {
    if (result.error.code === '23505') throw new Error('A room with this room code already exists.')
    throw new Error(result.error.message)
  }
}

export async function deleteClassroom(id) {
  const { error } = await supabase.from('classrooms').delete().eq('id', id)
  if (error?.code === '23503') {
    throw new Error('This room is used by timetable entries and cannot be deleted. Disable it to keep the timetable history intact.')
  }
  if (error) throw new Error(error.message)
}

export async function setClassroomActive(id, isActive) {
  const { error } = await supabase.from('classrooms').update({ is_active: isActive }).eq('id', id)
  if (error) throw new Error(error.message)
}
