import { useQuery } from '@tanstack/react-query'
import { FileEntry } from '../../types/files'
import api from '~/lib/api'

const useMapRegionFiles = () => {
  return useQuery<FileEntry[]>({
    queryKey: ['map-region-files'],
    queryFn: async () => {
      const files = await api.listMapRegionFiles()
      if (!files) throw new Error('Unable to load installed map files')
      return files
    },
    staleTime: 5 * 60 * 1000, // 5 minutes
  })
}

export default useMapRegionFiles
