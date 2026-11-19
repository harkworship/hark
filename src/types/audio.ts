export interface DeviceInfo {
  id: string
  name: string
  sample_rate: number
  channels: number
  is_default: boolean
}

export interface AudioLevel {
  rms: number
  peak: number
  /**
   * The transcription session whose capture measured it. The mic check's
   * levels and the zero sent with a lost source have none.
   */
  session?: number | null
}

export interface AudioConfig {
  device_id: string | null
  sample_rate: number
  gain: number
}
