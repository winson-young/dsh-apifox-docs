<?php

namespace app\controller;

use support\Request;
use support\Response;

class FleetController
{
    public function status(Request $request): Response
    {
        return json(['fleet' => ['available' => true, 'assets' => 1]]);
    }

    public function metadata(Request $request): Response
    {
        $field = $request->get('field', 'owner');

        return json([$field => $request->post($field)]);
    }
}
