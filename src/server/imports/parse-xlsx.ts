import ExcelJS from 'exceljs';

const MAX_COLUMNS = 100;

function pad(value: number, size = 2): string {
  return String(value).padStart(size, '0');
}

function cellToText(cell: ExcelJS.Cell): string {
  const value = cell.value;
  if (value === null || value === undefined) return '';
  if (value instanceof Date) {
    return `${pad(value.getUTCFullYear(), 4)}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
  }
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('');
    }
    if ('text' in value && typeof value.text === 'string') return value.text;
    if ('result' in value) return String(value.result ?? '');
    return '';
  }
  return String(value);
}

/**
 * Reads every sheet of an .xlsx workbook after the ZIP preflight. Rejects any
 * formula cell and converts native dates to civil dates in UTC.
 */
export async function parseXlsx(buffer: Buffer): Promise<{ name: string; rows: string[][] }[]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  return workbook.worksheets.map((worksheet) => {
    const rows: string[][] = [];
    worksheet.eachRow({ includeEmpty: false }, (row) => {
      if (row.cellCount > MAX_COLUMNS) throw new Error('xlsx_too_many_columns');
      const values: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell) => {
        if (cell.type === ExcelJS.ValueType.Formula) throw new Error('xlsx_formula_not_allowed');
        values.push(cellToText(cell));
      });
      rows.push(values);
    });
    return { name: worksheet.name, rows };
  });
}
