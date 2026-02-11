import { NextResponse } from 'next/server';

export interface ApiSuccessResponse<T = unknown> {
  success: true;
  data: T;
}

export interface ApiErrorResponse {
  success: false;
  error: string;
  code?: string;
}

export type ApiResponse<T = unknown> = ApiSuccessResponse<T> | ApiErrorResponse;

export function successResponse<T>(data: T, status = 200): NextResponse<ApiSuccessResponse<T>> {
  return NextResponse.json({ success: true, data }, { status });
}

export function errorResponse(
  message: string,
  status = 500,
  code?: string
): NextResponse<ApiErrorResponse> {
  return NextResponse.json(
    { success: false, error: message, code },
    { status }
  );
}

export const ApiErrors = {
  badRequest: (message: string, code?: string) => errorResponse(message, 400, code),
  unauthorized: (message = 'Unauthorized') => errorResponse(message, 401, 'UNAUTHORIZED'),
  notFound: (message = 'Not found') => errorResponse(message, 404, 'NOT_FOUND'),
  serverError: (message = 'Internal server error') => errorResponse(message, 500, 'SERVER_ERROR'),
  validationError: (message: string) => errorResponse(message, 400, 'VALIDATION_ERROR'),
  insufficientBalance: (message = 'Insufficient balance') => errorResponse(message, 400, 'INSUFFICIENT_BALANCE'),
  transactionFailed: (message: string) => errorResponse(message, 500, 'TRANSACTION_FAILED'),
};
