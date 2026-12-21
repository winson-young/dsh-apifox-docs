<?php

namespace app\controller;

use Respect\Validation\Validator as v;
use support\Request;

class LogController
{
    public function tirePressureActivationProgramRecordList(Request $request)
    {
        $input = v::input($request->get(), [
            'page' => v::intVal()->positive(),
            'page_size' => v::intVal()->between(1, 100),
        ] + self::filterRules());
        return json(['total' => 1]);
    }

    public function exportTirePressureActivationProgramRecord(Request $request)
    {
        $filters = v::input($request->get(), self::filterRules());
        return LogService::export($filters);
    }

    private static function filterRules(): array
    {
        return [
            'device_sn' => v::optional(v::stringType()),
            'start_time' => v::optional(v::stringType()),
            'end_time' => v::optional(v::stringType()),
        ];
    }
}
