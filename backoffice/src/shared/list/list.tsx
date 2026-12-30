import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import LinearProgress from '@mui/material/LinearProgress'
import MenuItem from '@mui/material/MenuItem'
import Paper from '@mui/material/Paper'
import Stack from '@mui/material/Stack'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableContainer from '@mui/material/TableContainer'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import TableSortLabel from '@mui/material/TableSortLabel'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { rowSortingFeature, tableFeatures, useTable, type ColumnDef } from '@tanstack/react-table'
import { useMemo, type ReactNode } from 'react'
import { z } from 'zod'
import { ApiError, pageSchema, useApi } from '../api'
import { Failure, Loading } from '../ui'
import { Filters } from './filters'
import { isFiltered, pageSizes, requestValues, useListState, type ListQuestions } from './state'

const features = tableFeatures({ rowSortingFeature })
const noRows: never[] = []

export interface Column<Row> {
  readonly id: string
  readonly header: string
  readonly cell: (row: Row) => ReactNode
}

/** Everything that differs between two lists. Keep it outside of components, so that it stays the same object. */
export interface ListDefinition<Schema extends z.ZodType<{ id: string }>> extends ListQuestions {
  /** Below `/api/v1/admin/`. */
  readonly path: string
  /** What the rows are, for example `accounts`. */
  readonly name: string
  /** The fields of a row. Others that Core may send are dropped here, so they can never show up by accident. */
  readonly row: Schema
  readonly columns: readonly Column<z.output<Schema>>[]
}

export const defineList = <Schema extends z.ZodType<{ id: string }>>(definition: ListDefinition<Schema>) => definition

/** One list of Core. Core filters, sorts and divides into pages. This only asks and shows the one page. */
export function EntityList<Schema extends z.ZodType<{ id: string }>>({ list }: { list: ListDefinition<Schema> }) {
  type Row = z.output<Schema>
  const api = useApi()
  const { state, ...actions } = useListState(list)
  const values = requestValues(state)
  const schema = useMemo(() => pageSchema(list.row), [list])
  const page = useQuery({
    queryKey: ['admin', list.path, values],
    queryFn: ({ signal }) => api.get(list.path, { schema, query: values, signal }),
    // The rows stay, marked as old, until the next ones are here.
    placeholderData: keepPreviousData,
  })
  const rows: Row[] = page.data?.items ?? noRows
  const columns = useMemo(() => list.columns.map((column): ColumnDef<typeof features, Row> => ({
    id: column.id, header: column.header, accessorFn: row => row, cell: ({ row }) => column.cell(row.original),
    enableSorting: !state.sortFixed && list.sorts.some(sort => sort.column === column.id),
  })), [list, state.sortFixed])
  const table = useTable({
    features, columns, data: rows, getRowId: row => row.id, manualSorting: true, enableMultiSort: false,
    state: { sorting: state.sort ? [{ id: state.sort.column, desc: state.sort.descending }] : [] },
  })

  /** The other direction of the same column, if Core offers it, or the first sort of another column. */
  function sortBy(column: string) {
    const offered = list.sorts.filter(sort => sort.column === column)
    const next = offered.find(sort => state.sort?.column !== column || sort.descending !== state.sort.descending)
    if (next) actions.setSort(next)
  }

  const old = page.isPlaceholderData
  const wrongCursor = page.error instanceof ApiError && page.error.kind === 'invalid' && actions.first
  const filtered = isFiltered(list.filters, state.filters)
  return (
    <Box>
      <Filters filters={list.filters} values={state.filters} onChange={actions.setFilter} onClear={actions.clearFilters} />
      {page.isPending ? <Loading label={'Loading ' + list.name} />
        : page.isError ? <>
          <Failure error={page.error} onRetry={() => void page.refetch()} />
          {wrongCursor && <Button onClick={actions.first} sx={{ mt: 1 }}>Go to the first page</Button>}
        </>
        : <>
          <Box sx={{ height: 4 }}>{page.isFetching && <LinearProgress aria-label={'Loading ' + list.name} />}</Box>
          {rows.length === 0 ? <Alert severity="info">{filtered ? `No ${list.name} match these filters.` : state.cursor ? 'There is nothing after the last page.' : `There are no ${list.name}.`}</Alert>
            // A wide table scrolls on its own, also with the keyboard.
            : <TableContainer component={Paper} variant="outlined" tabIndex={0} role="region" aria-label={'Table of ' + list.name} aria-busy={old} sx={{ opacity: old ? 0.5 : 1 }}>
              <Table size="small">
                <TableHead>
                  {table.getHeaderGroups().map(group => (
                    <TableRow key={group.id}>
                      {group.headers.map(({ id, column }) => {
                        const direction = column.getIsSorted()
                        const label = list.columns.find(one => one.id === column.id)!.header
                        return (
                          <TableCell key={id} scope="col" sortDirection={direction} sx={{ whiteSpace: 'nowrap' }}>
                            {column.getCanSort()
                              ? <TableSortLabel active={!!direction} direction={direction || 'asc'} onClick={() => sortBy(column.id)}>{label}</TableSortLabel>
                              : label}
                          </TableCell>
                        )
                      })}
                    </TableRow>
                  ))}
                </TableHead>
                <TableBody>
                  {table.getRowModel().rows.map(row => (
                    <TableRow key={row.id} hover>
                      {row.getAllCells().map(cell => <TableCell key={cell.id} sx={{ whiteSpace: 'nowrap' }}><table.FlexRender cell={cell} /></TableCell>)}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>}
          <Stack direction="row" useFlexGap component="nav" aria-label="Pages" sx={{ flexWrap: 'wrap', alignItems: 'center', gap: 1, mt: 2 }}>
            <Typography role="status" variant="body2" color="textSecondary" sx={{ flexGrow: 1 }}>{old ? 'Loading…' : `${rows.length} on this page`}</Typography>
            <TextField select size="small" label="Rows" value={state.limit} onChange={event => actions.setLimit(Number(event.target.value))}>
              {pageSizes.map(size => <MenuItem key={size} value={size}>{size}</MenuItem>)}
            </TextField>
            {actions.first && <Button disabled={old} onClick={actions.first}>First</Button>}
            <Button disabled={old || !actions.previous} onClick={actions.previous}>Previous</Button>
            <Button disabled={old || !page.data.nextCursor} onClick={() => actions.next(page.data.nextCursor!)}>Next</Button>
          </Stack>
        </>}
    </Box>
  )
}
